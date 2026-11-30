import { sourcePublished } from "./dates.js";
import { fetchText } from "./http.js";
import { htmlToText } from "./text.js";
import type { RatedVacancy, Source, Vacancy } from "./types.js";
import { isVacancyUrl, maxSnippetLength, mergeByTitle, sourceVacancy } from "./vacancy.js";

/**
 * SmartRecruiters' public Posting API (`https://api.smartrecruiters.com/v1/companies/<id>/postings`).
 * Listing pages carry titles, locations and remote/hybrid flags; full HTML
 * sections live at each item's `ref` URL and are fetched only for titles that
 * could pass the profile (`titleCheck`).
 */

interface SmartRecruitersLocation {
  city?: string;
  country?: string;
  fullLocation?: string;
  remote?: boolean;
  hybrid?: boolean;
}

interface SmartRecruitersListed {
  id?: string;
  name?: string;
  releasedDate?: string;
  company?: { identifier?: string; name?: string };
  location?: SmartRecruitersLocation;
  department?: { label?: string };
  ref?: string;
}

interface SmartRecruitersSection {
  title?: string;
  text?: string;
}

interface SmartRecruitersDetail extends SmartRecruitersListed {
  postingUrl?: string;
  compensation?: { min?: number; max?: number; currency?: string; period?: string };
  jobAd?: {
    sections?: {
      companyDescription?: SmartRecruitersSection;
      jobDescription?: SmartRecruitersSection;
      qualifications?: SmartRecruitersSection;
      additionalInformation?: SmartRecruitersSection;
    };
  };
}

const pageSize = 100;
const maxPages = 5;
const detailPauseMs = 200;

/** The API URL of a SmartRecruiters company board, by its identifier in `jobs.smartrecruiters.com/<id>`. */
export function smartRecruitersBoardUrl(identifier: string): string {
  return `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(identifier)}/postings`;
}

function pageUrl(baseUrl: string, offset: number): string {
  const url = new URL(baseUrl);
  url.searchParams.set("limit", String(pageSize));
  url.searchParams.set("offset", String(offset));
  return url.href;
}

function fallbackPostingUrl(item: SmartRecruitersListed, source: Source): string {
  const companyId = item.company?.identifier ?? new URL(source.url).pathname.split("/")[3] ?? "company";
  return `https://jobs.smartrecruiters.com/${encodeURIComponent(companyId)}/${encodeURIComponent(item.id ?? "")}`;
}

function locationsOf(item: SmartRecruitersListed): string[] {
  const place = item.location?.fullLocation?.replace(/,\s*,/g, ",").replace(/^,\s*|,\s*$/g, "").trim()
    || [item.location?.city, item.location?.country].filter(Boolean).join(", ").trim();
  return place ? [place] : [];
}

function isRemote(item: SmartRecruitersListed): boolean {
  return item.location?.remote === true;
}

function conditions(item: SmartRecruitersListed, locations: string[], detail?: SmartRecruitersDetail): string {
  const format = isRemote(item) ? "Remote" : item.location?.hybrid ? "Hybrid" : item.location ? "On-site" : undefined;
  const comp = detail?.compensation;
  const salary = comp && (comp.min || comp.max)
    ? `${comp.currency ?? ""} ${[comp.min, comp.max].filter(Boolean).join("–")}${comp.period ? ` / ${comp.period.toLowerCase()}` : ""}`.trim()
    : undefined;
  return [format, locations.join("; "), salary, item.department?.label?.trim()]
    .filter(Boolean)
    .join(" · ");
}

export function formatSmartRecruitersDetail(detail: SmartRecruitersDetail): string {
  const sections = detail.jobAd?.sections;
  if (!sections) return "";
  return [sections.companyDescription, sections.jobDescription, sections.qualifications, sections.additionalInformation]
    .map((section) => {
      const body = section?.text ? htmlToText(section.text) : "";
      if (!body) return "";
      return section?.title?.trim() ? `${section.title.trim()}\n${body}` : body;
    })
    .filter(Boolean)
    .join("\n\n");
}

export function parseSmartRecruitersListing(source: Source, pagesJson: string[]): Array<{ item: SmartRecruitersListed; vacancy: Vacancy; locations: string[] }> {
  const raw: SmartRecruitersListed[] = [];
  for (const json of pagesJson) {
    const parsed = JSON.parse(json) as { content?: SmartRecruitersListed[] };
    raw.push(...(parsed.content ?? []));
  }
  const listed = raw.filter((item) => item.id && item.name);
  return mergeByTitle(
    listed,
    (item) => item.name,
    locationsOf,
    (candidate, current) => isRemote(candidate) && !isRemote(current),
  ).flatMap(({ job: item, locations }) => {
    const url = new URL(fallbackPostingUrl(item, source));
    if (!isVacancyUrl(source, url)) return [];
    const company = source.company ?? item.company?.name?.trim();
    const vacancy = sourceVacancy(source, {
      title: item.name!.trim(),
      ...(company ? { company } : {}),
      url: url.href,
      snippet: conditions(item, locations),
      ...(item.location ? { remote: isRemote(item) } : {}),
      ...sourcePublished(item.releasedDate),
    });
    return [{ item, vacancy, locations }];
  });
}

export async function collectSmartRecruiters(
  source: Source,
  rate: (vacancies: Vacancy[]) => RatedVacancy[],
  titleCheck: (title: string) => boolean = () => true,
  noteListed?: (vacancies: Vacancy[]) => void,
): Promise<RatedVacancy[]> {
  const pages: string[] = [];
  for (const boardUrl of [source.url, ...(source.extraUrls ?? [])]) {
    for (let page = 0; page < maxPages; page += 1) {
      const json = await fetchText(pageUrl(boardUrl, page * pageSize));
      pages.push(json);
      const { content, totalFound } = JSON.parse(json) as { content?: unknown[]; totalFound?: number };
      if (!content?.length || (totalFound !== undefined && (page + 1) * pageSize >= totalFound)) break;
    }
  }
  const entries = parseSmartRecruitersListing(source, pages);
  noteListed?.(entries.map((entry) => entry.vacancy));

  // Record every non-matching title in the tally immediately without fetching its detail JSON.
  const skipped = entries.filter(({ vacancy }) => !titleCheck(vacancy.title)).map(({ vacancy }) => vacancy);
  if (skipped.length) rate(skipped);

  const candidates = entries.filter(({ vacancy }) => titleCheck(vacancy.title));
  const enriched: Vacancy[] = [];
  for (const [index, { item, vacancy, locations }] of candidates.entries()) {
    if (!item.ref) {
      enriched.push(vacancy);
      continue;
    }
    if (index > 0) await new Promise((resolve) => setTimeout(resolve, detailPauseMs));
    try {
      const detail = JSON.parse(await fetchText(item.ref)) as SmartRecruitersDetail;
      const url = detail.postingUrl ? new URL(detail.postingUrl).href : vacancy.url;
      const body = formatSmartRecruitersDetail(detail);
      const snippet = [conditions(item, locations, detail), body].filter(Boolean).join("\n\n").slice(0, maxSnippetLength);
      enriched.push({ ...vacancy, url, snippet });
    } catch {
      enriched.push(vacancy);
    }
  }
  return rate(enriched);
}
