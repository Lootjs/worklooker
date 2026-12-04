import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { TelegramClient } from "teleproto";
import { StringSession } from "teleproto/sessions";
import { dataPath } from "./data-files.js";
import { sourcePublished } from "./dates.js";
import { extractCompanyFromText, formatVacancyText } from "./scrape.js";
import { wantApplyBotSource } from "./sources.js";
import { compareQueueOrder } from "./store.js";
import { digestPattern, wordEnd, wordStart } from "./text.js";
import type { RatedVacancy, Source, Vacancy } from "./types.js";
import { sourceVacancy } from "./vacancy.js";

const sessionPath = dataPath("telegram.session");
/** Minimum score for Saved Messages notifications: "good" (9+) and "strong" (12+), not "review". */
export const minTelegramNotifyScore = 9;
const maxTelegramMessageLength = 3_800;
let localEnvironmentLoaded = false;

interface TelegramCredentials {
  apiId: number;
  apiHash: string;
}

async function loadLocalEnvironment(): Promise<void> {
  if (localEnvironmentLoaded) return;
  localEnvironmentLoaded = true;
  try {
    const contents = await readFile(".env", "utf8");
    for (const line of contents.split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!match || process.env[match[1]] !== undefined) continue;
      process.env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, "$2");
    }
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

async function credentialsFromEnvironment(): Promise<TelegramCredentials | undefined> {
  await loadLocalEnvironment();
  const apiId = Number(process.env.TELEGRAM_API_ID);
  const apiHash = process.env.TELEGRAM_API_HASH?.trim();
  return Number.isInteger(apiId) && apiId > 0 && apiHash ? { apiId, apiHash } : undefined;
}

async function readSession(): Promise<string | undefined> {
  try {
    return (await readFile(sessionPath, "utf8")).trim() || undefined;
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function telegramSetupIsConfigured(): Promise<boolean> {
  return (await credentialsFromEnvironment()) !== undefined;
}

/** Credentials and a saved login: sources read through the user's own account can run. */
export async function telegramSessionIsReady(): Promise<boolean> {
  return (await telegramSetupIsConfigured()) && (await readSession()) !== undefined;
}

function messageTitle(text: string): string {
  return text.split(/\r?\n/).find((line) => line.trim())?.replace(/^#+\s*/, "").trim().slice(0, 160) || "Вакансия из WantApply";
}

/** Reads messages already visible to the user's own Telegram account. */
export async function scrapeWantApplyBot(): Promise<Vacancy[]> {
  const credentials = await credentialsFromEnvironment();
  const savedSession = await readSession();
  if (!credentials || !savedSession) return [];

  const client = new TelegramClient(new StringSession(savedSession), credentials.apiId, credentials.apiHash, { connectionRetries: 3 });
  try {
    await client.connect();
    const vacancies: Vacancy[] = [];
    for await (const message of client.iterMessages("wantapply_bot", { limit: 100 })) {
      const text = message.message?.trim();
      if (!text) continue;
      const title = messageTitle(text);
      const company = extractCompanyFromText(title, text);
      const url = message.buttons?.flat().map((button) => button.url).find((candidate): candidate is string => Boolean(candidate)) ?? wantApplyBotSource.url;
      vacancies.push({
        source: wantApplyBotSource.id,
        sourceName: wantApplyBotSource.name,
        title,
        ...(company ? { company } : {}),
        url,
        snippet: text.slice(0, 1_500),
        remoteByDefault: false,
        // Telegram dates are Unix seconds.
        ...sourcePublished(message.date ? message.date * 1_000 : undefined),
        fetchedAt: new Date().toISOString(),
      });
    }
    return vacancies;
  } finally {
    await client.disconnect();
  }
}

/**
 * Group messages to read per collection. A busy job group posts about a
 * hundred a day, and collections run every few hours, so this covers days.
 */
const groupMessageLimit = 300;

/** Job seekers post résumés in the same groups: "#резюме", "#cv", "Ищу работу". */
const resumePattern = new RegExp(
  `${wordStart}#(?:резюме|resume|cv|ищу_?работу|lookingforjob|opentowork)${wordEnd}|^\\s*(?:ищу\\s+работу|резюме)${wordEnd}`,
  "imu",
);

/** One group message as a vacancy, or nothing for résumés, digests and empty posts. */
export function groupMessageVacancy(source: Source, handle: string, message: { id: number; date?: number; message?: string }): Vacancy | undefined {
  const text = message.message?.trim();
  if (!text || resumePattern.test(text) || digestPattern.test(text)) return undefined;
  const formatted = formatVacancyText(text, source.name);
  return sourceVacancy(source, {
    ...formatted,
    url: `https://t.me/${handle}/${message.id}`,
    // Telegram dates are Unix seconds.
    ...sourcePublished(message.date ? message.date * 1_000 : undefined),
  });
}

/**
 * A public Telegram group read through the user's own session. Groups have no
 * web preview at t.me/s/, but a public one can be read without joining it.
 */
export async function scrapeTelegramGroup(source: Source): Promise<Vacancy[]> {
  const credentials = await credentialsFromEnvironment();
  const savedSession = await readSession();
  if (!credentials || !savedSession) throw new Error("нужен вход в Telegram: pnpm telegram:login");
  const handle = new URL(source.url).pathname.split("/").filter(Boolean)[0]!;

  const client = new TelegramClient(new StringSession(savedSession), credentials.apiId, credentials.apiHash, { connectionRetries: 3 });
  try {
    await client.connect();
    const vacancies: Vacancy[] = [];
    for await (const message of client.iterMessages(handle, { limit: groupMessageLimit })) {
      const vacancy = groupMessageVacancy(source, handle, message);
      if (vacancy) vacancies.push(vacancy);
    }
    return vacancies;
  } finally {
    await client.disconnect();
  }
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function formatDigestEntry(vacancy: RatedVacancy): string {
  const fit = vacancy.score >= 12 ? "Сильное соответствие" : "Хорошее соответствие";
  const heading = vacancy.company ? `${vacancy.title} — ${vacancy.company}` : vacancy.title;
  const meta = [fit, vacancy.sourceName, ...vacancy.reasons].join(" · ");
  return `<b>${escapeHtml(heading)}</b>\n${escapeHtml(meta)}\n${escapeHtml(vacancy.url)}`;
}

/**
 * Formats newly added vacancies with `score >= 9` into HTML chunks under
 * Telegram's 4096-character limit, ordered with strong matches first.
 */
export function formatTelegramDigest(vacancies: RatedVacancy[]): string[] {
  const notable = vacancies
    .filter((vacancy) => vacancy.score >= minTelegramNotifyScore)
    .sort((a, b) => compareQueueOrder(a, b));
  if (!notable.length) return [];

  const header = `<b>Worklooker · новые вакансии (${notable.length})</b>`;
  const chunks: string[] = [];
  let current = header;
  for (const vacancy of notable) {
    const entry = formatDigestEntry(vacancy);
    const candidate = `${current}\n\n${entry}`;
    if (candidate.length > maxTelegramMessageLength && current !== header) {
      chunks.push(current);
      current = entry;
    } else {
      current = candidate;
    }
  }
  chunks.push(current);
  return chunks;
}

/**
 * Posts newly found "strong" and "good" vacancies to the user's own Saved
 * Messages (`me`). Quietly returns `0` when Telegram is not configured locally.
 */
export async function notifyTelegramSavedMessages(vacancies: RatedVacancy[]): Promise<number> {
  const chunks = formatTelegramDigest(vacancies);
  if (!chunks.length) return 0;
  const credentials = await credentialsFromEnvironment();
  const savedSession = await readSession();
  if (!credentials || !savedSession) return 0;

  const client = new TelegramClient(new StringSession(savedSession), credentials.apiId, credentials.apiHash, { connectionRetries: 3 });
  try {
    await client.connect();
    for (const message of chunks) {
      await client.sendMessage("me", { message, parseMode: "html", linkPreview: false });
    }
    return vacancies.filter((vacancy) => vacancy.score >= minTelegramNotifyScore).length;
  } finally {
    await client.disconnect();
  }
}

export async function loginTelegram(): Promise<void> {
  const credentials = await credentialsFromEnvironment();
  if (!credentials) throw new Error("Укажите TELEGRAM_API_ID и TELEGRAM_API_HASH перед входом.");
  const readline = await import("node:readline/promises");
  const terminal = readline.createInterface({ input: process.stdin, output: process.stdout });
  const session = new StringSession("");
  const client = new TelegramClient(session, credentials.apiId, credentials.apiHash, { connectionRetries: 3 });
  try {
    await client.start({
      phoneNumber: () => terminal.question("Номер телефона в международном формате: "),
      password: () => terminal.question("Пароль двухэтапной проверки (если есть): "),
      phoneCode: () => terminal.question("Код из Telegram: "),
      onError: (error) => { console.error(error.message); },
    });
    await mkdir(dirname(sessionPath), { recursive: true });
    await writeFile(sessionPath, client.session.save(), { mode: 0o600 });
    console.log(`Telegram-сессия сохранена локально в ${sessionPath}.`);
  } finally {
    terminal.close();
    await client.disconnect();
  }
}
