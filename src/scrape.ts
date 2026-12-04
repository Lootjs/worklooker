import { chromium, type Browser, type Page } from "playwright";
import { sourcePublished } from "./dates.js";
import { isTelegramChannel } from "./sources.js";
import { digestPattern, phrasePattern, tidyLines, wordEnd, wordStart } from "./text.js";
import type { Source, Vacancy } from "./types.js";
import { isVacancyUrl, maxSnippetLength, sourceVacancy } from "./vacancy.js";

/** `date` is the post's own time, where the page shows it (Telegram previews). */
type LinkCandidate = { href: string; text: string; title?: string; company?: string; date?: string };

// JavaScript's `\b` only understands ASCII, so Cyrillic words need explicit
// Unicode boundaries.
// A capitalised first and last name, followed by a role. The name check must be
// case-sensitive and the role check case-insensitive, so they are separate.
const authorName = /^([А-ЯЁ][а-яё-]+\s+[А-ЯЁ][а-яё-]+)\s+/u;
const roleStart = /^(?:head\s+of|frontend|front-end|tech(?:nical)?\s+lead|cto|senior|staff|principal|lead|middle|разработчик[а-яё]*|фронтенд[а-яё]*|техлид[а-яё]*|руководител[а-яё]*)(?![\p{L}\p{N}_])/iu;
function authorOf(text: string): string | undefined {
  const match = text.match(authorName);
  return match && roleStart.test(text.slice(match[0].length)) ? match[1] : undefined;
}
const titleBoundary = /[📍💎🚀]|(?<![\p{L}\p{N}_])(?:remote|удал[её]н|опыт|experience|требован|команда|услови)/iu;
/** Preview pages to read per channel, about 20 posts each. */
const telegramHistoryPages = 5;
const detailPauseMs = 1_000;
const detailRetryBackoffMs = [4_000, 10_000];

function absoluteUrl(href: string, baseUrl: string): string | undefined {
  try {
    const url = new URL(href, baseUrl);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

const labelledCompany = new RegExp(`${wordStart}(?:компани[яи]|работодател[ья]|company|employer)\\s*:\\s*([^\\n;|•·🎯🏠📍💎🚀💸✅━]{2,60})`, "iu");
const buildingEmojiCompany = /🏢\s*(?:(?:компани[яи]|company)\s*:\s*)?([^\n;|•·🎯🏠📍💎🚀💸✅━]{2,60})/iu;
const inCompanyInTitle = new RegExp(`${wordStart}(?:в|at)\\s+([^\\n;|•·🎯🏠📍💎🚀💸✅—–:]{2,50}?)(?:\\s*(?:$|[—–:;]|https?:|[🎯🏠📍💎🚀💸✅]))`, "iu");
const slashCompanyInTitle = /\/\s*([\p{L}\p{N}][\p{L}\p{N}.&' -]{1,35}?)\s*(?:[✅🔥⚡️🌍🌎🌏]+\s*)?$/u;
const notCompanyPhrase = new RegExp(`${wordStart}(?:рф|росси[а-яё]*|сша|европ[а-яё]*|снг|казахстан[а-яё]*|москв[а-яё]*|петербург[а-яё]*|спб|команд[а-яё]*|отдел[а-яё]*|штат[а-яё]*|продукт[а-яё]*|проект[а-яё]*|стартап[а-яё]*|компани[а-яё]*|крупн[а-яё]*|международн[а-яё]*|сфер[а-яё]*|област[а-яё]*|направлени[а-яё]*|разработк[а-яё]*|удал[её]н[а-яё]*|офис[а-яё]*|гибрид[а-яё]*|fintech|gamedev|edtech|crypto|web3|ai|it|b2b|b2c|saas|team|product|startup|company|remote|hybrid|office|worldwide|europe)${wordEnd}`, "iu");
const roleOrTechInCompany = new RegExp(`${wordStart}(?:developer|engineer|engineering|manager|lead|leader|director|architect|cto|ceo|head|senior|staff|middle|junior|full[\\s-]*stack|front[\\s-]*end|back[\\s-]*end|devops|qa|react|vue|angular|node|typescript|javascript|python|java|golang|разработчик[а-яё]*|руководител[а-яё]*|тимлид[а-яё]*|техлид[а-яё]*|архитектор[а-яё]*|инженер[а-яё]*|директор[а-яё]*|сеньор[а-яё]*)${wordEnd}`, "iu");

function cleanCandidateCompany(raw: string | undefined, strict = false): string | undefined {
  const cleaned = raw?.replace(/^[\s"«„']+|[.,!?\s"»“']+$/g, "").replace(/\s+/g, " ").trim();
  if (!cleaned || cleaned.length < 2 || cleaned.length > 50) return undefined;
  if (/https?:\/\//i.test(cleaned)) return undefined;
  if (strict && (notCompanyPhrase.test(cleaned) || roleOrTechInCompany.test(cleaned))) return undefined;
  return cleaned;
}

/**
 * Extracts an explicitly written company name from a free-text vacancy post
 * (`🏢 OperAI`, `Компания: dTelecom`, `Tech Lead в Kleos`, `CTO / Karta.io ✅`).
 */
export function extractCompanyFromText(title: string, text = ""): string | undefined {
  const combined = `${title}\n${text}`;
  const explicit = cleanCandidateCompany(combined.match(labelledCompany)?.[1] ?? combined.match(buildingEmojiCompany)?.[1]);
  if (explicit && !notCompanyPhrase.test(explicit)) return explicit;

  const flatTitle = title.replace(/\s+/g, " ").trim();
  const afterIn = cleanCandidateCompany(flatTitle.match(inCompanyInTitle)?.[1], true);
  if (afterIn) return afterIn;

  return cleanCandidateCompany(flatTitle.match(slashCompanyInTitle)?.[1], true);
}

/** Splits a free-text post into title, author, company and description. */
export function formatVacancyText(text: string, sourceName: string): Pick<Vacancy, "title" | "author" | "company" | "snippet"> {
  const body = tidyLines(text)
    .replace(/^\d{1,2}:\d{2}\s+/, "")
    .replace(new RegExp(String.raw`^${phrasePattern(sourceName).source}\s+`, "i"), "")
    .replace(/^(?:#[\p{L}\d_]+\s*)+/u, "")
    .replace(/^(?:→\s*)?(?:откликнуться\s+)?тут(?![\p{L}\p{N}_])\s*/iu, "")
    .trim();
  // Title and author are found on one flattened line; the description keeps its lines.
  const raw = body.replace(/\s+/g, " ");
  // Telegram messages often begin with a person's name and then the role.
  // Treat that name as metadata, rather than letting it compete with the job title.
  const author = authorOf(raw);
  const titleStart = author ? raw.slice(author.length).trim() : raw;
  const boundary = titleStart.search(titleBoundary);
  const title = (titleStart.slice(0, boundary > 20 ? boundary : 120).trim()) || raw.slice(0, 120);
  // Only the opening copy goes: the title may come up again in the text.
  const snippet = tidyLines(body
    .replace(title ? phrasePattern(title) : /$^/, "")
    .replace(author ? phrasePattern(author) : /$^/, ""));
  const company = extractCompanyFromText(title, body);
  return {
    title,
    ...(author ? { author } : {}),
    ...(company ? { company } : {}),
    snippet: snippet.slice(0, 1_200),
  };
}

/**
 * A listing card holds short metadata (location, salary, format, date), one
 * element per line. Join it into one line, without the title and company that
 * the card already shows, or logo initials.
 */
function cardDetails(text: string, shown: Array<string | undefined>): string {
  const hidden = new Set(shown.filter(Boolean).map((value) => value!.replace(/\s+/g, " ").trim().toLowerCase()));
  return tidyLines(text)
    .split("\n")
    // A line may prefix the title with a flag or emoji, so long values match as
    // substrings; short ones (a company like "AR") only as the whole line.
    .filter((line) => line.length > 2 && ![...hidden].some((value) => value.length >= 6 ? line.toLowerCase().includes(value) : line.toLowerCase() === value))
    .join(" · ")
    .slice(0, 1_200);
}

function uniqueByUrl(candidates: LinkCandidate[], source: Source): Vacancy[] {
  const seen = new Set<string>();
  return candidates.flatMap(({ href, text, title, company, date }) => {
    const url = absoluteUrl(href, source.url);
    const cleaned = text.replace(/\s+/g, " ").trim();
    // A digest is a bundle of several jobs: keeping it as one vacancy would
    // make the title, score and destination link misleading.
    if (!url || !cleaned || digestPattern.test(text) || seen.has(url)) return [];
    const pathname = new URL(url).pathname;
    // Only preserve a known vacancy detail URL. In a Telegram post, this is
    // the permalink to the post itself — never one of its incidental links.
    if (!isVacancyUrl(source, url)) return [];
    // Avoid menu and result-page links that happen to match broadly.
    if (pathname === new URL(source.url).pathname) return [];
    // Structured cards already name the title; only free text needs guessing.
    const formatted = title
      ? { title: title.replace(/\s+/g, " ").trim(), company: company ?? extractCompanyFromText(title), snippet: cardDetails(text, [title, company]) }
      : formatVacancyText(text, source.name);
    const resolvedCompany = company?.trim() || formatted.company?.trim();
    seen.add(url);
    return [sourceVacancy(source, {
      title: formatted.title,
      ...("author" in formatted && formatted.author ? { author: formatted.author } : {}),
      ...(resolvedCompany ? { company: resolvedCompany } : {}),
      url,
      snippet: formatted.snippet,
      ...sourcePublished(date),
    })];
  });
}

async function open(page: Page, url: string): Promise<void> {
  const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
  if (!response || response.status() >= 400) {
    throw new Error(`сайт вернул HTTP ${response?.status() ?? "без ответа"}`);
  }
}

/** Reads the newest posts, then follows the preview's "older posts" link. */
async function scrapeTelegramPreview(page: Page, source: Source): Promise<LinkCandidate[]> {
  const messages: LinkCandidate[] = [];
  let hasMessages = false;
  let url: string | undefined = source.url;
  for (let pageIndex = 0; url && pageIndex < telegramHistoryPages; pageIndex += 1) {
    await open(page, url);
    // Channels with the web preview disabled redirect from /s/handle to /handle.
    if (!new URL(page.url()).pathname.startsWith("/s/")) {
      throw new Error("канал закрыл веб-превью, читать его можно только через Telegram-клиент");
    }
    const batch = await page.locator(".tgme_widget_message").evaluateAll((items, linkedVacancies) => {
      let hasMessages = false;
      const candidates = items.flatMap((item) => {
        const permalink = item.querySelector("a.tgme_widget_message_date") as HTMLAnchorElement | null;
        const messageText = item.querySelector(".tgme_widget_message_text") as HTMLElement | null;
        const text = messageText?.innerText.trim() ?? "";
        const date = permalink?.querySelector("time")?.getAttribute("datetime") ?? undefined;
        if (!permalink?.href || !messageText || !text) return [];
        hasMessages = true;
        if (!linkedVacancies) return [{ href: permalink.href, text, date }];

        return Array.from(messageText.querySelectorAll("a")).flatMap((link) => {
          // The feed renders each vacancy as a labelled link followed by details up to the next line break.
          if (!/(?<![\p{L}\p{N}_])вакансия\s*$/iu.test(link.previousSibling?.textContent ?? "")) return [];
          const title = link.innerText.trim();
          if (!title || link.hostname !== "t.me") return [];
          let details = "";
          for (let next = link.nextSibling; next && next.nodeName !== "BR"; next = next.nextSibling) {
            details += next.textContent ?? "";
          }
          const employer = details.match(/^\s+в\s+([^,]+)(?:,\s*|$)/iu);
          const company = employer?.[1]?.trim();
          const text = details.slice(employer?.[0].length ?? 0).trim() || title;
          return [{ href: link.href, title, text, company, date }];
        });
      });
      return { candidates, hasMessages };
    }, source.telegramVacancyLinks ?? false);
    hasMessages ||= batch.hasMessages;
    messages.push(...batch.candidates);
    const older = await page.locator('a.tme_messages_more[href*="before="]').first().getAttribute("href", { timeout: 1_000 }).catch(() => null);
    url = older ? new URL(older, page.url()).href : undefined;
  }
  if (source.telegramVacancyLinks && !hasMessages) {
    throw new Error("канал не отдал посты: возможно, изменилась вёрстка");
  }
  return messages;
}

async function scrapeListing(page: Page, source: Source, url: string): Promise<LinkCandidate[]> {
  await open(page, url);
  if (source.waitForSelector) await page.waitForSelector(source.waitForSelector, { timeout: 20_000 });
  else await page.waitForTimeout(2_000);

  if (source.card) {
    const { item, title, company } = source.card;
    return page.locator(item).evaluateAll((cards, selectors) =>
      cards.flatMap((card) => {
        const titleElement = card.querySelector(selectors.title) as HTMLElement | null;
        // A card may be the link itself, with the title as a heading inside it.
        const link = (card instanceof HTMLAnchorElement ? card : titleElement) as HTMLAnchorElement | null;
        if (!titleElement || !link?.href) return [];
        const companyText = selectors.company ? (card.querySelector(selectors.company) as HTMLElement | null)?.innerText : undefined;
        return [{ href: link.href, title: titleElement.innerText, company: companyText, text: (card as HTMLElement).innerText }];
      }), { title, company });
  }

  const candidates = await page.locator("a[href]").evaluateAll((anchors) =>
    anchors.map((anchor) => {
      const element = anchor as HTMLAnchorElement;
      const card = element.closest('article, li, [role="listitem"], [class*="card"]') ?? element.parentElement;
      const companyNode = card?.querySelector('a[href*="/compan"], [class*="company"]') as HTMLElement | null;
      return {
        href: element.href,
        text: ((element as HTMLElement).innerText || element.textContent || "").trim(),
        cardText: ((card as HTMLElement | null)?.innerText || "").trim(),
        company: companyNode && companyNode !== element ? companyNode.innerText.trim() : undefined,
      };
    }),
  );
  return candidates.map(({ href, text, cardText, company }) => ({
    href,
    ...(text ? { title: text } : {}),
    ...(company ? { company } : {}),
    text: cardText && cardText !== text ? `${text}\n${cardText}` : text,
  }));
}

/**
 * Adds the full description from each vacancy page to the card metadata. A
 * page that fails to load keeps its listing snippet rather than failing the source.
 */
export async function withDetailDescriptions<T extends Vacancy>(source: Source, vacancies: T[], browser: Browser): Promise<T[]> {
  const selector = source.detailDescription;
  if (!selector || !vacancies.length) return vacancies;
  const context = await browser.newContext({ viewport: { width: 1440, height: 1200 } });
  try {
    const page = await context.newPage();
    const enriched: T[] = [];
    for (const [index, vacancy] of vacancies.entries()) {
      // GeekJob rate-limits bursts: it answers HTTP 200 with its own
      // "503 · Сервис временно недоступен" page, which has no description.
      // Space the requests out and back off before retrying.
      if (index > 0) await page.waitForTimeout(detailPauseMs);
      let description = "";
      for (const backoff of [0, ...detailRetryBackoffMs]) {
        if (backoff) await page.waitForTimeout(backoff);
        try {
          await open(page, vacancy.url);
          description = tidyLines(await page.locator(selector).first().innerText({ timeout: 5_000 }));
          break;
        } catch {
          // Keep the listing snippet if every attempt fails.
        }
      }
      enriched.push(description ? { ...vacancy, snippet: [vacancy.snippet, description].filter(Boolean).join("\n\n").slice(0, maxSnippetLength) } : vacancy);
    }
    return enriched;
  } finally {
    await context.close();
  }
}

/**
 * Fetches visible vacancy-card links. The generic extractor avoids depending on
 * undocumented site APIs. Pass a shared browser when collecting many sources.
 */
export async function scrapeSource(source: Source, sharedBrowser?: Browser): Promise<Vacancy[]> {
  const browser = sharedBrowser ?? await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1200 } });
  try {
    const page = await context.newPage();
    if (isTelegramChannel(source)) return uniqueByUrl(await scrapeTelegramPreview(page, source), source);

    const candidates: LinkCandidate[] = [];
    for (const url of [source.url, ...(source.extraUrls ?? [])]) candidates.push(...await scrapeListing(page, source, url));
    return uniqueByUrl(candidates, source);
  } finally {
    await context.close();
    if (!sharedBrowser) await browser.close();
  }
}
