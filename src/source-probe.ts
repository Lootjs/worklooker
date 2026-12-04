import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { probeSingleSource } from "./collect.js";
import { fetchText } from "./http.js";
import type { SourceReport } from "./source-reports.js";
import {
  allSources,
  ashbySource,
  greenhouseSource,
  habrCareerSource,
  leverSource,
  peopleforceSource,
  pinpointSource,
  smartRecruitersSource,
  teamtailorSource,
  telegramSource,
  workableSource,
} from "./sources.js";
import type { Source } from "./types.js";

export type CandidateKind = "канал" | "площадка";
export type CandidateVerdict = "добавлен" | "подходит" | "нет свежих подходящих" | "мало подходящих" | "недоступен" | "требует входа";

export interface DetectedCandidate {
  name: string;
  kind: CandidateKind;
  canonicalUrl: string;
  engine: string;
  source: Source;
  codeSnippet: string;
}

export interface CandidateRow {
  name: string;
  kind: CandidateKind;
  url: string;
  checkedOn: string;
  verdict: CandidateVerdict;
  reason: string;
}

const candidatesPath = process.env.WORKLOOKER_CANDIDATES_PATH ?? "docs/source-candidates.md";

function slugToId(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "candidate";
}

function titleCaseSlug(slug: string): string {
  return slug
    .replace(/[-_]+/g, " ")
    .replace(/\b[a-z]/g, (letter) => letter.toUpperCase())
    .trim() || slug;
}

/** Accepts `@channel`, `t.me/channel`, bare domains or full `https://` URLs. */
export function normalizeProbeInput(raw: string): URL {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("Укажите ссылку или @канал: pnpm source:probe <url>");
  if (trimmed.startsWith("@")) return new URL(`https://t.me/s/${trimmed.slice(1)}`);
  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const url = new URL(withProtocol);
  if (url.hostname === "t.me" || url.hostname === "telegram.me") {
    const parts = url.pathname.split("/").filter(Boolean);
    const handle = parts[0] === "s" ? parts[1] : parts[0];
    if (!handle) throw new Error(`Не удалось выделить имя канала из ${raw}`);
    return new URL(`https://t.me/s/${handle}`);
  }
  return url;
}

function detectDirectUrl(url: URL): DetectedCandidate | undefined {
  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split("/").filter(Boolean);

  if (host === "t.me") {
    const handle = segments[0] === "s" ? segments[1] : segments[0];
    if (!handle) return undefined;
    const id = slugToId(handle);
    const canonicalUrl = `https://t.me/s/${handle}`;
    const source = allSources.find((item) => normalizeUrlKey(item.url) === normalizeUrlKey(canonicalUrl));
    return {
      name: `@${handle}`,
      kind: "канал",
      canonicalUrl,
      engine: "Telegram web preview",
      source: source ?? telegramSource(id, `@${handle}`, handle),
      codeSnippet: `telegramSource("${id}", "${handle}", "${handle}"),`,
    };
  }

  if (host === "jobs.ashbyhq.com" || (host === "api.ashbyhq.com" && segments[0] === "posting-api" && segments[1] === "job-board")) {
    const slug = host === "jobs.ashbyhq.com" ? segments[0] : segments[2];
    if (!slug) return undefined;
    const id = slugToId(slug);
    const name = titleCaseSlug(slug);
    return {
      name,
      kind: "площадка",
      canonicalUrl: `https://jobs.ashbyhq.com/${slug}`,
      engine: "Ashby API",
      source: ashbySource(id, name, slug),
      codeSnippet: `ashbySource("${id}", "${name}", "${slug}"),`,
    };
  }

  if (host === "boards.greenhouse.io" || host === "job-boards.greenhouse.io" || host === "boards-api.greenhouse.io") {
    const token = host === "boards-api.greenhouse.io" ? segments[2] : segments[0];
    if (!token) return undefined;
    const id = slugToId(token);
    const name = titleCaseSlug(token);
    return {
      name,
      kind: "площадка",
      canonicalUrl: `https://boards.greenhouse.io/${token}`,
      engine: "Greenhouse API",
      source: greenhouseSource(id, name, [token], new RegExp(`^/${token}/jobs/\\d+`, "i")),
      codeSnippet: `greenhouseSource("${id}", "${name}", ["${token}"], /^\\/${token}\\/jobs\\/\\d+/i),`,
    };
  }

  if (host === "jobs.lever.co" || (host === "api.lever.co" && segments[1] === "postings")) {
    const slug = host === "jobs.lever.co" ? segments[0] : segments[2];
    if (!slug) return undefined;
    const id = slugToId(slug);
    const name = titleCaseSlug(slug);
    return {
      name,
      kind: "площадка",
      canonicalUrl: `https://jobs.lever.co/${slug}`,
      engine: "Lever API",
      source: leverSource(id, name, slug),
      codeSnippet: `leverSource("${id}", "${name}", "${slug}"),`,
    };
  }

  if (host.endsWith(".pinpointhq.com")) {
    const slug = host.slice(0, -".pinpointhq.com".length);
    if (!slug) return undefined;
    const id = slugToId(slug);
    const name = titleCaseSlug(slug);
    return {
      name,
      kind: "площадка",
      canonicalUrl: `https://${slug}.pinpointhq.com`,
      engine: "Pinpoint JSON",
      source: pinpointSource(id, name, slug),
      codeSnippet: `pinpointSource("${id}", "${name}", "${slug}"),`,
    };
  }

  if (host === "apply.workable.com") {
    const slug = segments[0] === "api" ? segments[3] : segments[0];
    if (!slug || slug === "j") return undefined;
    const id = slugToId(slug);
    const name = titleCaseSlug(slug);
    return {
      name,
      kind: "площадка",
      canonicalUrl: `https://apply.workable.com/${slug}`,
      engine: "Workable v3 API",
      source: workableSource(id, name, slug),
      codeSnippet: `workableSource("${id}", "${name}", "${slug}"),`,
    };
  }

  if (host === "jobs.smartrecruiters.com" || host === "careers.smartrecruiters.com" || host === "api.smartrecruiters.com") {
    const identifier = host === "api.smartrecruiters.com" ? segments[2] : segments[0];
    if (!identifier) return undefined;
    const id = slugToId(identifier);
    const name = titleCaseSlug(identifier);
    return {
      name,
      kind: "площадка",
      canonicalUrl: `https://jobs.smartrecruiters.com/${identifier}`,
      engine: "SmartRecruiters API",
      source: smartRecruitersSource(id, name, identifier),
      codeSnippet: `smartRecruitersSource("${id}", "${name}", "${identifier}"),`,
    };
  }

  if (host.endsWith(".peopleforce.io")) {
    const slug = host.slice(0, -".peopleforce.io".length);
    const id = slugToId(slug);
    const name = titleCaseSlug(slug);
    return {
      name,
      kind: "площадка",
      canonicalUrl: url.origin,
      engine: "PeopleForce JSON",
      source: peopleforceSource(id, name, url.origin),
      codeSnippet: `peopleforceSource("${id}", "${name}", "${url.origin}"),`,
    };
  }

  if (host === "career.habr.com" && segments[0] === "companies" && segments[1]) {
    const alias = segments[1];
    const id = slugToId(alias);
    const name = titleCaseSlug(alias);
    return {
      name,
      kind: "площадка",
      canonicalUrl: `https://career.habr.com/companies/${alias}/vacancies`,
      engine: "Habr Career",
      source: habrCareerSource(id, name, alias),
      codeSnippet: `habrCareerSource("${id}", "${name}", "${alias}"),`,
    };
  }

  if (/\.rss$|\.xml$/i.test(url.pathname)) {
    const hostSlug = host.replace(/^www\./, "").split(".")[0] ?? "feed";
    const id = slugToId(hostSlug);
    const name = titleCaseSlug(hostSlug);
    return {
      name,
      kind: "площадка",
      canonicalUrl: url.href,
      engine: "RSS",
      source: { id, name, url: url.href, format: "rss", remoteByDefault: false, vacancyPathPatterns: [/.+/] },
      codeSnippet: `{ id: "${id}", name: "${name}", url: "${url.href}", format: "rss", remoteByDefault: false, vacancyPathPatterns: [/\\/jobs?\\//] },`,
    };
  }

  return undefined;
}

/** Detects embedded ATS boards, Teamtailor RSS or Schema.org JSON-LD inside a careers page. */
export function detectCandidateSource(rawUrl: string | URL, html = ""): DetectedCandidate {
  const url = typeof rawUrl === "string" ? normalizeProbeInput(rawUrl) : rawUrl;
  const direct = detectDirectUrl(url);
  if (direct) return direct;

  const embeddedPatterns: Array<[RegExp, (slug: string) => URL]> = [
    [/https?:\/\/jobs\.ashbyhq\.com\/([\w-]+)/i, (slug) => new URL(`https://jobs.ashbyhq.com/${slug}`)],
    [/https?:\/\/(?:job-)?boards\.greenhouse\.io\/([\w-]+)/i, (token) => new URL(`https://boards.greenhouse.io/${token}`)],
    [/"board"\s*:\s*\{\s*"token"\s*:\s*"([\w-]+)"/i, (token) => new URL(`https://boards.greenhouse.io/${token}`)],
    [/https?:\/\/jobs\.lever\.co\/([\w-]+)/i, (slug) => new URL(`https://jobs.lever.co/${slug}`)],
    [/https?:\/\/([\w-]+)\.pinpointhq\.com\b/i, (slug) => new URL(`https://${slug}.pinpointhq.com`)],
    [/https?:\/\/apply\.workable\.com\/(?!j\b|api\b)([\w-]+)/i, (slug) => new URL(`https://apply.workable.com/${slug}`)],
    [/https?:\/\/(?:jobs|careers)\.smartrecruiters\.com\/([\w-]+)/i, (id) => new URL(`https://jobs.smartrecruiters.com/${id}`)],
    [/https?:\/\/([\w-]+)\.peopleforce\.io\b/i, (slug) => new URL(`https://${slug}.peopleforce.io`)],
  ];
  for (const [pattern, toUrl] of embeddedPatterns) {
    const match = html.match(pattern)?.[1];
    if (match) {
      const detected = detectDirectUrl(toUrl(match));
      if (detected) return { ...detected, canonicalUrl: url.href };
    }
  }

  if (/jobs\.rss/i.test(html) || /teamtailor/i.test(html)) {
    const hostLabel = url.hostname.replace(/^(?:www|careers|jobs|talent)\./, "").split(".")[0] ?? "company";
    const id = slugToId(hostLabel);
    const name = titleCaseSlug(hostLabel);
    return {
      name,
      kind: "площадка",
      canonicalUrl: url.origin,
      engine: "Teamtailor RSS",
      source: teamtailorSource(id, name, url.origin),
      codeSnippet: `teamtailorSource("${id}", "${name}", "${url.origin}"),`,
    };
  }

  const hostLabel = url.hostname.replace(/^(?:www|careers|jobs|people)\./, "").split(".")[0] ?? "site";
  const id = slugToId(hostLabel);
  const name = titleCaseSlug(hostLabel);
  const vacancyPath = /\/(?:vacanc|jobs?|careers?\/v|openings?|positions?|postings?)\b/i;

  if (/application\/ld(?:\+|&#x2B;|&#43;)json/i.test(html) && /JobPosting|ItemList/.test(html)) {
    return {
      name,
      kind: "площадка",
      canonicalUrl: url.href,
      engine: "JSON-LD",
      source: { id, name, url: url.href, format: "json-ld", remoteByDefault: false, vacancyPathPatterns: [vacancyPath] },
      codeSnippet: `{ id: "${id}", name: "${name}", url: "${url.href}", format: "json-ld", remoteByDefault: false, vacancyPathPatterns: [${vacancyPath.toString()}] },`,
    };
  }

  return {
    name,
    kind: "площадка",
    canonicalUrl: url.href,
    engine: "Browser",
    source: { id, name, url: url.href, remoteByDefault: false, vacancyPathPatterns: [vacancyPath] },
    codeSnippet: `{ id: "${id}", name: "${name}", url: "${url.href}", remoteByDefault: false, vacancyPathPatterns: [${vacancyPath.toString()}] },`,
  };
}

function normalizeUrlKey(raw: string): string {
  try {
    const url = new URL(raw);
    return `${url.hostname.toLowerCase().replace(/^www\./, "")}${url.pathname.replace(/\/+$/, "").toLowerCase()}`;
  } catch {
    return raw.trim().toLowerCase().replace(/\/+$/, "");
  }
}

export function isAlreadyConfigured(candidate: DetectedCandidate): boolean {
  const keys = new Set([normalizeUrlKey(candidate.canonicalUrl), normalizeUrlKey(candidate.source.url)]);
  return allSources.some((source) => keys.has(normalizeUrlKey(source.url)) || source.id === candidate.source.id);
}

export function evaluateCandidateVerdict(candidate: DetectedCandidate, report: SourceReport): { verdict: CandidateVerdict; reason: string } {
  const alreadyAdded = isAlreadyConfigured(candidate);
  if (report.error) {
    if (/HTTP (?:401|403)|капча|вход/i.test(report.error)) {
      return { verdict: "требует входа", reason: `${candidate.engine}: ${report.error}` };
    }
    return { verdict: "недоступен", reason: `${candidate.engine}: ${report.error}` };
  }
  const passShare = report.found ? report.matched / report.found : 0;
  const pct = report.found ? `${Math.round(passShare * 1000) / 10}%` : "0%";
  const summary = `${candidate.engine}: ${report.found} вакансий, прошло ${report.matched} (${pct})`;
  if (alreadyAdded) return { verdict: "добавлен", reason: summary };
  if (!report.matched) return { verdict: "нет свежих подходящих", reason: summary };
  if (passShare < 0.02) return { verdict: "мало подходящих", reason: `${summary} — доля прохода ниже 2%` };
  return { verdict: "подходит", reason: summary };
}

function escapeCell(value: string): string {
  return value.replaceAll("|", "\\|").replace(/\r?\n/g, " ").trim();
}

/** Updates an existing table row by URL or candidate name, or appends a new row at the end. */
export function upsertCandidateRow(markdown: string, row: CandidateRow): string {
  const formatted = `| ${escapeCell(row.name)} | ${row.kind} | ${escapeCell(row.url)} | ${row.checkedOn} | ${row.verdict} | ${escapeCell(row.reason)} |`;
  const targetUrlKey = normalizeUrlKey(row.url);
  const targetNameKey = row.name.trim().toLowerCase();
  const lines = markdown.split(/\r?\n/);
  let lastTableLine = -1;
  let updated = false;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (!line.startsWith("|")) continue;
    lastTableLine = index;
    const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
    if (cells.length < 6 || cells[0] === "Кандидат" || /^-+$/.test(cells[0] ?? "")) continue;
    if (normalizeUrlKey(cells[2] ?? "") === targetUrlKey || (cells[0] ?? "").toLowerCase() === targetNameKey) {
      lines[index] = formatted;
      updated = true;
      break;
    }
  }

  if (!updated) {
    if (lastTableLine >= 0) lines.splice(lastTableLine + 1, 0, formatted);
    else lines.push(formatted);
  }
  return `${lines.join("\n").replace(/\n+$/, "")}\n`;
}

async function main(): Promise<void> {
  const rawArg = process.argv.slice(2).find((arg) => !arg.startsWith("-"));
  if (!rawArg) throw new Error("Использование: pnpm source:probe <url или @канал>");

  const url = normalizeProbeInput(rawArg);
  let html = "";
  if (!detectDirectUrl(url)) {
    html = await fetchText(url).catch(() => "");
  }
  const detected = detectCandidateSource(url, html);
  console.log(`Кандидат: ${detected.name} (${detected.kind}) · движок: ${detected.engine}`);
  console.log(`Источник чтения: ${detected.source.url}`);

  const { matched, report } = await probeSingleSource(detected.source);
  const { verdict, reason } = evaluateCandidateVerdict(detected, report);
  const checkedOn = new Date().toISOString().slice(0, 10);

  if (report.error) {
    console.log(`Ошибка: ${report.error}`);
  } else {
    const share = report.found ? `${Math.round((report.matched / report.found) * 1000) / 10}%` : "0%";
    console.log(`Найдено: ${report.found} · прошло профиль: ${report.matched} (${share})`);
    for (const vacancy of matched.slice(0, 5)) {
      console.log(`  + [${vacancy.score}] ${vacancy.title}${vacancy.company ? ` — ${vacancy.company}` : ""} (${vacancy.url})`);
    }
    const dropSummary = Object.entries(report.dropped)
      .map(([dropReason, group]) => `${dropReason}: ${group!.count}`)
      .join(", ");
    if (dropSummary) console.log(`Отсев: ${dropSummary}`);
  }
  console.log(`Вердикт: ${verdict}`);
  if (!isAlreadyConfigured(detected)) console.log(`Шаблон для src/sources.ts:\n  ${detected.codeSnippet}`);

  const existingDoc = await readFile(candidatesPath, "utf8");
  const nextDoc = upsertCandidateRow(existingDoc, {
    name: detected.name,
    kind: detected.kind,
    url: detected.canonicalUrl,
    checkedOn,
    verdict,
    reason,
  });
  await writeFile(candidatesPath, nextDoc);
  console.log(`Записано в ${candidatesPath}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
