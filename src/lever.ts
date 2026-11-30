import { sourcePublished } from "./dates.js";
import { fetchText } from "./http.js";
import { htmlToText, tidyLines } from "./text.js";
import type { Source, Vacancy } from "./types.js";
import { isVacancyUrl, mergeByTitle, sourceVacancy } from "./vacancy.js";

/**
 * Lever's public postings API (`https://api.lever.co/v0/postings/<slug>?mode=json`).
 * Returns every open role with full description, requirement lists, locations
 * and `workplaceType` (`remote`, `hybrid`, `onsite`, `unspecified`).
 */

interface LeverPosting {
  text?: string;
  hostedUrl?: string;
  createdAt?: number;
  workplaceType?: string;
  country?: string;
  description?: string;
  descriptionPlain?: string;
  lists?: Array<{ text?: string; content?: string }>;
  additional?: string;
  additionalPlain?: string;
  categories?: {
    location?: string;
    allLocations?: string[];
    department?: string;
    team?: string;
    commitment?: string;
  };
}

/** The API URL of a Lever board, by the slug in `jobs.lever.co/<slug>`. */
export function leverBoardUrl(slug: string): string {
  return `https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`;
}

function locationsOf(posting: LeverPosting): string[] {
  const all = posting.categories?.allLocations?.length
    ? posting.categories.allLocations
    : [posting.categories?.location, posting.country];
  return all.map((place) => place?.trim()).filter((place): place is string => !!place);
}

function isRemote(posting: LeverPosting): boolean | undefined {
  const kind = posting.workplaceType?.toLowerCase();
  if (kind === "remote") return true;
  if (kind === "hybrid" || kind === "onsite") return false;
  return undefined;
}

export function parseLeverPostings(source: Source, json: string): Vacancy[] {
  const postings = JSON.parse(json) as LeverPosting[];
  if (!Array.isArray(postings)) return [];
  const listed = postings.filter((posting) => posting.text && posting.hostedUrl);
  return mergeByTitle(
    listed,
    (posting) => posting.text,
    locationsOf,
    (candidate, current) => isRemote(candidate) === true && isRemote(current) !== true,
  ).flatMap(({ job: posting, locations }) => {
    const url = new URL(posting.hostedUrl!);
    if (!isVacancyUrl(source, url)) return [];
    const remote = isRemote(posting);
    const format = remote === true ? "Remote" : posting.workplaceType === "hybrid" ? "Hybrid" : posting.workplaceType === "onsite" ? "On-site" : undefined;
    const conditions = [format, locations.join("; "), posting.categories?.department?.trim(), posting.categories?.team?.trim()]
      .filter(Boolean)
      .join(" · ");
    const intro = posting.description ? htmlToText(posting.description) : tidyLines(posting.descriptionPlain ?? "");
    const lists = (posting.lists ?? [])
      .map((section) => [section.text?.trim(), section.content ? htmlToText(section.content) : ""].filter(Boolean).join("\n"))
      .filter(Boolean)
      .join("\n\n");
    const extra = posting.additional ? htmlToText(posting.additional) : tidyLines(posting.additionalPlain ?? "");
    const body = [intro, lists, extra].filter(Boolean).join("\n\n");
    return [sourceVacancy(source, {
      title: posting.text!.trim(),
      url: url.href,
      snippet: [conditions, body].filter(Boolean).join("\n\n"),
      ...(remote !== undefined ? { remote } : {}),
      ...sourcePublished(posting.createdAt),
    })];
  });
}

export async function scrapeLever(source: Source): Promise<Vacancy[]> {
  const vacancies: Vacancy[] = [];
  for (const boardUrl of [source.url, ...(source.extraUrls ?? [])]) {
    vacancies.push(...parseLeverPostings(source, await fetchText(boardUrl)));
  }
  return vacancies;
}
