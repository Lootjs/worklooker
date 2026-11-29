import { sourcePublished } from "./dates.js";
import { fetchText } from "./http.js";
import { decodeEntities, htmlToText, tidyLines } from "./text.js";
import type { Source, Vacancy } from "./types.js";
import { isVacancyUrl, sourceVacancy } from "./vacancy.js";

/**
 * hh.ru and its regional sites (hh.kz) through the public search page. The
 * API answers 403 without a token, but the page embeds the whole result as
 * JSON in `<template id="HH-Lux-InitialState">`. Each vacancy there has short
 * requirement and duty snippets, not the full text: robots.txt closes
 * /vacancy/* to bots, so vacancy pages are not read.
 * One search asks for the profile's roles in the title and its field in the
 * text, remote only, newest first.
 */

interface HhVacancy {
  vacancyId?: number;
  name?: string;
  company?: { name?: string; visibleName?: string };
  area?: { name?: string };
  publicationTime?: { $?: string };
  compensation?: { from?: number; to?: number; currencyCode?: string; gross?: boolean; noCompensation?: object };
  workFormats?: Array<{ workFormatsElement?: string[] }>;
  snippet?: { req?: string | null; resp?: string | null; cond?: string | null; skill?: string | null; desc?: string | null };
}

interface HhSearchState {
  vacancySearchResult?: {
    totalResults?: number;
    vacancies?: HhVacancy[];
    paging?: { pages?: Array<{ page: number }> } | null;
  };
}

/** Pages of 100 read per collection; newest first, so older ones matter less. */
const maxPages = 5;
/** robots.txt asks for a slow crawl; a handful of pages a run, read one at a time. */
const pagePauseMs = 3_000;

/** Phrases joined for hh's query language: `"tech lead" OR техлид* OR …`. hh's own `*` matches word endings. */
function anyOf(phrases: string[]): string {
  const terms = [...new Set(phrases.map((phrase) => phrase.trim().replace(/\s+/g, " ").replace(/["()]/g, "")).filter(Boolean))];
  return terms.map((term) => (term.includes(" ") ? `"${term}"` : term)).join(" OR ");
}

/**
 * The profile as one hh query: a role in the title and the field anywhere in
 * the text. Roles alone bring sales and call-centre team leads; the field
 * keeps the search to the user's speciality.
 */
export function hhQuery(roles: string[], field: string[]): string {
  const [role, area] = [anyOf(roles), anyOf(field)];
  return [role && `NAME:(${role})`, area && `(${area})`].filter(Boolean).join(" AND ");
}

/** One page of the search: `source.url` with the query, remote only, newest first. */
export function hhSearchUrl(source: Source, query: string, page: number): string {
  const url = new URL(source.url);
  if (query) url.searchParams.set("text", query);
  url.searchParams.set("work_format", "REMOTE");
  url.searchParams.set("order_by", "publication_time");
  url.searchParams.set("items_on_page", "100");
  url.searchParams.set("enable_snippets", "true");
  url.searchParams.set("page", String(page));
  return url.href;
}

/** The search state embedded in a result page; throws when the page has none (a captcha, a changed layout). */
export function parseHhSearchPage(html: string): { vacancies: HhVacancy[]; lastPage: number } {
  const match = html.match(/<template[^>]*id="HH-Lux-InitialState"[^>]*>([\s\S]*?)<\/template>/);
  if (!match) throw new Error("на странице поиска hh нет данных выдачи (капча или новая вёрстка)");
  const result = (JSON.parse(decodeEntities(match[1])) as HhSearchState).vacancySearchResult;
  if (!result) throw new Error("на странице поиска hh нет результатов поиска");
  const pages = result.paging?.pages?.map(({ page }) => page) ?? [];
  return { vacancies: result.vacancies ?? [], lastPage: pages.length ? Math.max(...pages) : 0 };
}

function salary(compensation: HhVacancy["compensation"]): string | undefined {
  if (!compensation || compensation.noCompensation || !(compensation.from || compensation.to)) return undefined;
  const amount = (value: number) => value.toLocaleString("ru-RU");
  const range = compensation.from && compensation.to
    ? `${amount(compensation.from)}–${amount(compensation.to)}`
    : compensation.from ? `от ${amount(compensation.from)}` : `до ${amount(compensation.to!)}`;
  const tax = compensation.gross === undefined ? "" : compensation.gross ? " до вычета налогов" : " на руки";
  return `${range} ${compensation.currencyCode ?? ""}${tax}`.replace(/\s+/g, " ").trim();
}

/** A vacancy from the search state, with its snippets as the description. */
export function hhVacancy(source: Source, job: HhVacancy): Vacancy | undefined {
  const title = job.name?.trim();
  if (!title || !job.vacancyId) return undefined;
  // Regional sites redirect to each other; one address keeps a vacancy one card.
  const url = new URL(`/vacancy/${job.vacancyId}`, source.url);
  url.hostname = url.hostname.split(".").slice(-2).join(".");
  if (!isVacancyUrl(source, url)) return undefined;
  const formats = (job.workFormats ?? []).flatMap((format) => format.workFormatsElement ?? []);
  const { req, resp, cond, skill, desc } = job.snippet ?? {};
  const conditions = [
    // Where the vacancy is posted; recruiting agencies post from their own city for employers abroad.
    job.area?.name ? `Регион на hh: ${job.area.name}` : undefined,
    formats.length ? `Формат: ${formats.map((format) => ({ REMOTE: "удалённо", HYBRID: "гибрид", ON_SITE: "офис", FIELD_WORK: "разъездной" })[format] ?? format).join(", ")}` : undefined,
    salary(job.compensation),
  ].filter(Boolean).join(" · ");
  const sections: Array<[string, string | null | undefined]> = [["", desc], ["Требования", req], ["Обязанности", resp], ["Условия", cond], ["Навыки", skill]];
  const company = (job.company?.visibleName ?? job.company?.name)?.trim();
  return sourceVacancy(source, {
    title,
    ...(company ? { company } : {}),
    url: url.href,
    // Snippets may carry search highlighting markup.
    snippet: tidyLines([
      conditions,
      ...sections.map(([label, text]) => [label, htmlToText(text ?? "")]).filter(([, text]) => text).map(([label, text]) => (label ? `${label}: ${text}` : text)),
    ].join("\n\n")),
    // The search asks for remote work; a vacancy may also offer the office.
    remote: formats.length ? formats.includes("REMOTE") : true,
    ...sourcePublished(job.publicationTime?.$),
  });
}

export async function scrapeHh(source: Source, roles: string[], field: string[]): Promise<Vacancy[]> {
  const query = hhQuery(roles, field);
  const byUrl = new Map<string, Vacancy>();
  for (let page = 0; page < maxPages; page++) {
    if (page > 0) await new Promise((resolve) => setTimeout(resolve, pagePauseMs));
    const { vacancies, lastPage } = parseHhSearchPage(await fetchText(hhSearchUrl(source, query, page)));
    for (const job of vacancies) {
      const vacancy = hhVacancy(source, job);
      if (vacancy && !byUrl.has(vacancy.url)) byUrl.set(vacancy.url, vacancy);
    }
    if (!vacancies.length || page >= lastPage) break;
  }
  return [...byUrl.values()];
}
