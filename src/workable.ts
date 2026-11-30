import { sourcePublished } from "./dates.js";
import { fetchText, HttpError } from "./http.js";
import { htmlToText } from "./text.js";
import type { RatedVacancy, Source, Vacancy } from "./types.js";
import { isVacancyUrl, maxSnippetLength, mergeByTitle, sourceVacancy } from "./vacancy.js";

/**
 * Workable's public career-page API (`POST /api/v3/accounts/<slug>/jobs` for
 * paginated listings and `GET /api/v2/accounts/<slug>/jobs/<shortcode>` for
 * descriptions of matching titles). Unlike the legacy v1 widget endpoint, v3/v2
 * serve Workable's own career boards without aggressive IP throttling.
 */

interface WorkableLocation {
  country?: string;
  city?: string;
  region?: string | null;
}

interface WorkableListed {
  shortcode?: string;
  title?: string;
  remote?: boolean;
  workplace?: string;
  published?: string;
  department?: string[];
  location?: WorkableLocation;
  locations?: WorkableLocation[];
}

interface WorkableDetail extends WorkableListed {
  description?: string;
  requirements?: string;
  benefits?: string;
}

const maxPages = 10;
const detailPauseMs = 200;

/** The v3 jobs API URL of a Workable board, by the slug in `apply.workable.com/<slug>`. */
export function workableBoardUrl(slug: string): string {
  return `https://apply.workable.com/api/v3/accounts/${encodeURIComponent(slug)}/jobs`;
}

function accountSlug(boardUrl: string): string {
  return new URL(boardUrl).pathname.split("/")[4] ?? "";
}

function detailUrl(slug: string, shortcode: string): string {
  return `https://apply.workable.com/api/v2/accounts/${encodeURIComponent(slug)}/jobs/${encodeURIComponent(shortcode)}`;
}

function publicJobUrl(slug: string, shortcode: string): string {
  return `https://apply.workable.com/${encodeURIComponent(slug)}/j/${encodeURIComponent(shortcode)}`;
}

function locationsOf(job: WorkableListed): string[] {
  const list = job.locations?.length ? job.locations : job.location ? [job.location] : [];
  return list
    .map((loc) => [loc.city, loc.country].filter(Boolean).join(", ").trim())
    .filter(Boolean);
}

function isRemote(job: WorkableListed): boolean | undefined {
  if (job.workplace === "remote" || job.remote === true) return true;
  if (job.workplace === "hybrid" || job.workplace === "on_site") return false;
  return job.remote === false ? false : undefined;
}

function conditions(job: WorkableListed, locations: string[]): string {
  const remote = isRemote(job);
  const format = remote === true ? "Remote" : job.workplace === "hybrid" ? "Hybrid" : remote === false ? "On-site" : undefined;
  const departments = (job.department ?? []).map((item) => item.trim()).filter(Boolean).join(", ");
  return [format, locations.join("; "), departments].filter(Boolean).join(" · ");
}

export function formatWorkableDetail(detail: WorkableDetail): string {
  return [
    ["", detail.description],
    ["Requirements", detail.requirements],
    ["Benefits", detail.benefits],
  ].map(([header, html]) => {
    const body = html ? htmlToText(html) : "";
    if (!body) return "";
    return header ? `${header}\n${body}` : body;
  }).filter(Boolean).join("\n\n");
}

export function parseWorkableListing(source: Source, slug: string, pagesJson: string[]): Array<{ item: WorkableListed; vacancy: Vacancy; locations: string[] }> {
  const raw: WorkableListed[] = [];
  for (const json of pagesJson) {
    const parsed = JSON.parse(json) as { results?: WorkableListed[] };
    raw.push(...(parsed.results ?? []));
  }
  const listed = raw.filter((job) => job.shortcode && job.title);
  return mergeByTitle(
    listed,
    (job) => job.title,
    locationsOf,
    (candidate, current) => isRemote(candidate) === true && isRemote(current) !== true,
  ).flatMap(({ job, locations }) => {
    const url = new URL(publicJobUrl(slug, job.shortcode!));
    if (!isVacancyUrl(source, url)) return [];
    const remote = isRemote(job);
    const vacancy = sourceVacancy(source, {
      title: job.title!.trim(),
      url: url.href,
      snippet: conditions(job, locations),
      ...(remote !== undefined ? { remote } : {}),
      ...sourcePublished(job.published),
    });
    return [{ item: job, vacancy, locations }];
  });
}

async function postListingPage(url: string, token?: string): Promise<string> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ query: "", location: [], department: [], worktype: [], remote: [], ...(token ? { token } : {}) }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new HttpError(response.status);
  return response.text();
}

export async function collectWorkable(
  source: Source,
  rate: (vacancies: Vacancy[]) => RatedVacancy[],
  titleCheck: (title: string) => boolean = () => true,
  noteListed?: (vacancies: Vacancy[]) => void,
): Promise<RatedVacancy[]> {
  const allEntries: Array<{ slug: string; item: WorkableListed; vacancy: Vacancy; locations: string[] }> = [];
  for (const boardUrl of [source.url, ...(source.extraUrls ?? [])]) {
    const slug = accountSlug(boardUrl);
    const pages: string[] = [];
    let token: string | undefined;
    for (let page = 0; page < maxPages; page += 1) {
      const json = await postListingPage(boardUrl, token);
      pages.push(json);
      const parsed = JSON.parse(json) as { nextPage?: string; results?: unknown[] };
      if (!parsed.nextPage || !parsed.results?.length) break;
      token = parsed.nextPage;
    }
    for (const entry of parseWorkableListing(source, slug, pages)) {
      allEntries.push({ slug, ...entry });
    }
  }
  noteListed?.(allEntries.map((entry) => entry.vacancy));

  const skipped = allEntries.filter(({ vacancy }) => !titleCheck(vacancy.title)).map(({ vacancy }) => vacancy);
  if (skipped.length) rate(skipped);

  const candidates = allEntries.filter(({ vacancy }) => titleCheck(vacancy.title));
  const enriched: Vacancy[] = [];
  for (const [index, { slug, item, vacancy, locations }] of candidates.entries()) {
    if (index > 0) await new Promise((resolve) => setTimeout(resolve, detailPauseMs));
    try {
      const detail = JSON.parse(await fetchText(detailUrl(slug, item.shortcode!))) as WorkableDetail;
      const remote = isRemote(detail) ?? vacancy.remote;
      const body = formatWorkableDetail(detail);
      const snippet = [conditions(detail, locations), body].filter(Boolean).join("\n\n").slice(0, maxSnippetLength);
      enriched.push({ ...vacancy, ...(remote !== undefined ? { remote } : {}), snippet });
    } catch {
      enriched.push(vacancy);
    }
  }
  return rate(enriched);
}
