import { sourcePublished } from "./dates.js";
import { fetchText } from "./http.js";
import { htmlToText } from "./text.js";
import type { Source, Vacancy } from "./types.js";
import { isVacancyUrl, mergeByTitle, sourceVacancy } from "./vacancy.js";

/**
 * Pinpoint's public job board JSON feed (`https://<slug>.pinpointhq.com/postings.json`).
 * One request returns every opening with its full HTML sections, workplace type
 * and compensation.
 */

interface PinpointPosting {
  id?: string | number;
  title?: string;
  url?: string;
  path?: string;
  workplace_type?: string | null;
  workplace_type_text?: string | null;
  compensation?: string | null;
  compensation_visible?: boolean;
  description?: string | null;
  key_responsibilities?: string | null;
  key_responsibilities_header?: string | null;
  skills_knowledge_expertise?: string | null;
  skills_knowledge_expertise_header?: string | null;
  benefits?: string | null;
  benefits_header?: string | null;
  created_at?: string | null;
  published_at?: string | null;
  location?: { name?: string | null; city?: string | null } | null;
  job?: { department?: { name?: string | null } | null } | null;
}

/** The JSON feed URL of a Pinpoint board, by the subdomain in `<slug>.pinpointhq.com`. */
export function pinpointBoardUrl(slug: string): string {
  return `https://${encodeURIComponent(slug)}.pinpointhq.com/postings.json`;
}

function locationsOf(posting: PinpointPosting): string[] {
  const parts = [posting.location?.name, posting.location?.city]
    .map((part) => part?.trim())
    .filter((part): part is string => !!part && part !== "/");
  return parts.length ? [[...new Set(parts)].join(", ")] : [];
}

function isRemote(posting: PinpointPosting): boolean | undefined {
  if (!posting.workplace_type) return undefined;
  return posting.workplace_type === "remote";
}

function formatSection(header: string | null | undefined, html: string | null | undefined): string {
  const body = html ? htmlToText(html) : "";
  if (!body) return "";
  return header?.trim() ? `${header.trim()}\n${body}` : body;
}

export function parsePinpointPostings(source: Source, json: string): Vacancy[] {
  const { data } = JSON.parse(json) as { data?: PinpointPosting[] };
  const listed = (data ?? []).filter((posting) => posting.title && (posting.url || posting.path));
  return mergeByTitle(
    listed,
    (posting) => posting.title,
    locationsOf,
    (candidate, current) => isRemote(candidate) === true && isRemote(current) !== true,
  ).flatMap(({ job: posting, locations }) => {
    const url = new URL(posting.url ?? posting.path!, source.url);
    if (!isVacancyUrl(source, url)) return [];
    const remote = isRemote(posting);
    // Avoid writing "remote" for onsite jobs so the profile matcher is not misled.
    const format = remote === true ? "Remote" : posting.workplace_type === "hybrid" ? "Hybrid" : posting.workplace_type === "onsite" ? "On-site" : undefined;
    const salary = posting.compensation_visible && posting.compensation?.trim() ? posting.compensation.trim() : undefined;
    const conditions = [format, locations.join("; "), salary, posting.job?.department?.name?.trim()]
      .filter(Boolean)
      .join(" · ");
    const sections = [
      formatSection(undefined, posting.description),
      formatSection(posting.key_responsibilities_header, posting.key_responsibilities),
      formatSection(posting.skills_knowledge_expertise_header, posting.skills_knowledge_expertise),
      formatSection(posting.benefits_header, posting.benefits),
    ].filter(Boolean).join("\n\n");
    return [sourceVacancy(source, {
      title: posting.title!.trim(),
      url: url.href,
      snippet: [conditions, sections].filter(Boolean).join("\n\n"),
      ...(remote !== undefined ? { remote } : {}),
      ...sourcePublished(posting.published_at ?? posting.created_at),
    })];
  });
}

export async function scrapePinpoint(source: Source): Promise<Vacancy[]> {
  const vacancies: Vacancy[] = [];
  for (const boardUrl of [source.url, ...(source.extraUrls ?? [])]) {
    vacancies.push(...parsePinpointPostings(source, await fetchText(boardUrl)));
  }
  return vacancies;
}
