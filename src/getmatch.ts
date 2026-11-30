import { sourcePublished } from "./dates.js";
import { fetchText } from "./http.js";
import { htmlToText } from "./text.js";
import type { RatedVacancy, Source, Vacancy } from "./types.js";
import { isVacancyUrl, maxSnippetLength, sourceVacancy } from "./vacancy.js";

/**
 * Getmatch's public JSON API (`/api/offers?l=remote&limit=100&p=…` for listings
 * and `/api/offers/<id>` for full descriptions of matching titles). Replaces
 * browser scraping, adding company names, location restrictions, stack tags
 * and full vacancy descriptions.
 */

interface GetmatchLocationRequirement {
  location_id?: string;
  format?: string;
  exclude?: boolean;
  ancestors?: string[];
  city?: string;
  country?: string;
}

interface GetmatchLocationItem {
  label?: string;
  format?: string;
  exclude?: boolean;
}

interface GetmatchOffer {
  id?: number;
  position?: string;
  url?: string;
  published_at?: string;
  is_active?: boolean;
  incognito_publication?: boolean;
  company?: { name?: string | null } | null;
  salary_hidden?: boolean;
  salary_display_from?: number | null;
  salary_display_to?: number | null;
  salary_currency?: string | null;
  salary_taxes?: string | null;
  offer_description?: string | null;
  description_html?: string | null;
  description?: string | null;
  stack_description?: string | null;
  skills_objects?: Array<{ name?: string }>;
  location_requirements?: GetmatchLocationRequirement[];
  location_items?: GetmatchLocationItem[];
}

const pageSize = 100;
const maxPages = 6;
const pagePauseMs = 300;
const detailPauseMs = 250;

export function getmatchOffersUrl(page = 1): string {
  const offset = (page - 1) * pageSize;
  return `https://getmatch.ru/api/offers?l=remote&limit=${pageSize}&offset=${offset}`;
}

function cleanCompany(offer: GetmatchOffer): string | undefined {
  if (offer.incognito_publication) return undefined;
  const name = offer.company?.name?.trim();
  if (!name || /^hidden$/i.test(name) || /^компания\s+скрыта/iu.test(name)) return undefined;
  return name;
}

function isRussiaLocation(loc: GetmatchLocationRequirement): boolean {
  return loc.location_id === "russia"
    || loc.country === "Россия"
    || (loc.ancestors ?? []).includes("russia");
}

function formatSalary(offer: GetmatchOffer): string | undefined {
  if (offer.salary_hidden || (!offer.salary_display_from && !offer.salary_display_to)) return undefined;
  const amount = (value: number) => value.toLocaleString("ru-RU");
  const range = offer.salary_display_from && offer.salary_display_to
    ? `${amount(offer.salary_display_from)}–${amount(offer.salary_display_to)}`
    : offer.salary_display_from ? `от ${amount(offer.salary_display_from)}` : `до ${amount(offer.salary_display_to!)}`;
  const tax = offer.salary_taxes === "net" ? " на руки" : offer.salary_taxes === "gross" ? " до вычета" : "";
  return `${range} ${offer.salary_currency ?? ""}${tax}`.replace(/\s+/g, " ").trim();
}

function conditions(offer: GetmatchOffer): { line: string; remote: boolean } {
  const reqs = (offer.location_requirements ?? []).filter((loc) => !loc.exclude);
  const remoteReqs = reqs.filter((loc) => loc.format === "remote");
  const remote = remoteReqs.length > 0;
  const russiaOnlyRemote = remote && remoteReqs.every(isRussiaLocation);
  const labels = (offer.location_items ?? [])
    .filter((item) => !item.exclude && item.label)
    .map((item) => item.label!.trim());
  const formatLabel = russiaOnlyRemote
    ? "Удалённо по России"
    : remote
      ? "Удалённо"
      : reqs.some((loc) => loc.format === "hybrid") ? "Гибрид" : "Офис";
  const skills = (offer.skills_objects ?? []).map((skill) => skill.name?.trim()).filter(Boolean);
  const line = [
    formatLabel,
    labels.length ? labels.join("; ") : undefined,
    formatSalary(offer),
    skills.length ? `Стек: ${skills.join(", ")}` : undefined,
  ].filter(Boolean).join(" · ");
  return { line, remote };
}

function bodyText(offer: GetmatchOffer): string {
  const full = [offer.description, offer.stack_description]
    .map((part) => (part ? htmlToText(part) : ""))
    .filter(Boolean)
    .join("\n\n");
  if (full) return full;
  return htmlToText(offer.description_html || offer.offer_description || "");
}

export function getmatchVacancy(source: Source, offer: GetmatchOffer): Vacancy | undefined {
  const title = offer.position?.trim();
  if (!title || offer.is_active === false || (!offer.url && !offer.id)) return undefined;
  const url = new URL(offer.url ?? `/vacancies/${offer.id}`, "https://getmatch.ru");
  url.search = "";
  if (!isVacancyUrl(source, url)) return undefined;
  const company = cleanCompany(offer);
  const { line, remote } = conditions(offer);
  const body = bodyText(offer);
  return sourceVacancy(source, {
    title,
    ...(company ? { company } : {}),
    url: url.href,
    snippet: [line, body].filter(Boolean).join("\n\n"),
    remote,
    ...sourcePublished(offer.published_at ? `${offer.published_at.replace(/Z?$/, "Z")}` : undefined),
  });
}

export function parseGetmatchOffersPage(source: Source, json: string): { offers: GetmatchOffer[]; vacancies: Vacancy[]; total: number } {
  const parsed = JSON.parse(json) as { meta?: { total?: number }; offers?: GetmatchOffer[] };
  const offers = parsed.offers ?? [];
  const vacancies = offers.flatMap((offer) => {
    const vacancy = getmatchVacancy(source, offer);
    return vacancy ? [vacancy] : [];
  });
  return { offers, vacancies, total: parsed.meta?.total ?? offers.length };
}

export async function collectGetmatch(
  source: Source,
  rate: (vacancies: Vacancy[]) => RatedVacancy[],
  titleCheck: (title: string) => boolean = () => true,
): Promise<RatedVacancy[]> {
  const byId = new Map<number, { offer: GetmatchOffer; vacancy: Vacancy }>();
  for (let page = 1; page <= maxPages; page += 1) {
    if (page > 1) await new Promise((resolve) => setTimeout(resolve, pagePauseMs));
    const json = await fetchText(getmatchOffersUrl(page));
    const { offers, total } = parseGetmatchOffersPage(source, json);
    for (const offer of offers) {
      if (!offer.id || byId.has(offer.id)) continue;
      const vacancy = getmatchVacancy(source, offer);
      if (vacancy) byId.set(offer.id, { offer, vacancy });
    }
    if (!offers.length || page * pageSize >= total) break;
  }

  const all = [...byId.values()];
  const skipped = all.filter(({ vacancy }) => !titleCheck(vacancy.title)).map(({ vacancy }) => vacancy);
  if (skipped.length) rate(skipped);

  // Listing summaries already filter out Russia-only and non-remote jobs; fetch
  // full descriptions only for candidates that pass the listing check.
  const preliminary = rate(all.filter(({ vacancy }) => titleCheck(vacancy.title)).map(({ vacancy }) => vacancy));
  const byUrl = new Map(all.map((entry) => [entry.vacancy.url, entry]));

  const enriched: Vacancy[] = [];
  for (const [index, passed] of preliminary.entries()) {
    const entry = byUrl.get(passed.url);
    if (!entry?.offer.id) {
      enriched.push(passed);
      continue;
    }
    if (index > 0) await new Promise((resolve) => setTimeout(resolve, detailPauseMs));
    try {
      const detail = JSON.parse(await fetchText(`https://getmatch.ru/api/offers/${entry.offer.id}`)) as GetmatchOffer;
      enriched.push(getmatchVacancy(source, { ...entry.offer, ...detail }) ?? entry.vacancy);
    } catch {
      enriched.push(entry.vacancy);
    }
  }
  return rate(enriched);
}
