import { sourcePublished } from "./dates.js";
import { fetchText, HttpError } from "./http.js";
import { htmlToText } from "./text.js";
import type { RatedVacancy, Source, Vacancy } from "./types.js";
import { isVacancyUrl, maxSnippetLength, sourceVacancy } from "./vacancy.js";

/**
 * No Fluff Jobs through the public JSON API its site uses: a search
 * (`POST /api/search/posting`) lists titles, companies, seniority and places;
 * `GET /api/posting/<id>` returns the description, read only for titles that
 * can pass the profile. A source URL is a site address with the search in
 * `?criteria=`, as the site's own search box writes it, e.g.
 * `remote category=frontend seniority=senior`.
 */

interface NfjPlace {
  city?: string;
  country?: { name?: string };
}

interface NfjListed {
  id?: string;
  url?: string;
  title?: string;
  name?: string;
  seniority?: string[];
  posted?: number;
  fullyRemote?: boolean;
  location?: { places?: NfjPlace[]; fullyRemote?: boolean };
  salary?: { from?: number; to?: number; currency?: string; type?: string };
}

interface NfjDetail {
  details?: { description?: string };
  requirements?: { musts?: Array<{ value?: string }>; nices?: Array<{ value?: string }> };
  specs?: { dailyTasks?: string[] };
}

/** One search answers with up to this many postings; enough for a narrow criteria string. */
const pageSize = 100;
const detailPauseMs = 300;

function searchUrl(): string {
  const url = new URL("https://nofluffjobs.com/api/search/posting");
  url.search = new URLSearchParams({ pageTo: "1", pageSize: String(pageSize), salaryCurrency: "PLN", salaryPeriod: "month", region: "pl", language: "en-GB" }).toString();
  return url.href;
}

/** A site search address for `criteria`, the form `url` and `extraUrls` take. */
export function noFluffJobsSearch(criteria: string): string {
  const url = new URL("https://nofluffjobs.com/");
  url.searchParams.set("criteria", criteria);
  return url.href;
}

function isRemote(job: NfjListed): boolean {
  return job.location?.fullyRemote === true || job.fullyRemote === true;
}

function conditions(job: NfjListed): string {
  const countries = [...new Set((job.location?.places ?? []).map((place) => place.country?.name?.trim()).filter(Boolean))];
  const salary = job.salary?.from
    ? `${job.salary.from}–${job.salary.to ?? job.salary.from} ${job.salary.currency ?? ""} (${job.salary.type ?? ""})`.replace(/\s+\(\)$/, "")
    : undefined;
  return [
    isRemote(job) ? "Fully remote" : "Hybrid or on-site",
    countries.length ? `Countries: ${countries.join(", ")}` : undefined,
    (job.seniority ?? []).join(", ") || undefined,
    salary,
  ].filter(Boolean).join(" · ");
}

export function parseNoFluffJobsSearch(source: Source, json: string): Array<{ id: string; vacancy: Vacancy; conditions: string }> {
  const { postings } = JSON.parse(json) as { postings?: NfjListed[] };
  return (postings ?? []).flatMap((job) => {
    const title = job.title?.trim();
    if (!job.id || !job.url || !title) return [];
    const url = new URL(`/job/${job.url}`, "https://nofluffjobs.com");
    if (!isVacancyUrl(source, url)) return [];
    const line = conditions(job);
    return [{
      id: job.id,
      conditions: line,
      vacancy: sourceVacancy(source, {
        title,
        ...(job.name?.trim() ? { company: job.name.trim() } : {}),
        url: url.href,
        snippet: line,
        remote: isRemote(job),
        ...sourcePublished(job.posted),
      }),
    }];
  });
}

export function formatNoFluffJobsDetail(detail: NfjDetail): string {
  const list = (items: Array<{ value?: string }> | undefined) => (items ?? []).map((item) => item.value?.trim()).filter(Boolean).join(", ");
  return [
    htmlToText(detail.details?.description ?? ""),
    detail.specs?.dailyTasks?.length ? `Tasks\n${detail.specs.dailyTasks.join("\n")}` : "",
    list(detail.requirements?.musts) ? `Must have: ${list(detail.requirements?.musts)}` : "",
    list(detail.requirements?.nices) ? `Nice to have: ${list(detail.requirements?.nices)}` : "",
  ].filter(Boolean).join("\n\n");
}

async function search(criteria: string): Promise<string> {
  const response = await fetch(searchUrl(), {
    method: "POST",
    headers: { "Content-Type": "application/infiniteSearch+json", Accept: "application/json" },
    body: JSON.stringify({ rawSearch: criteria }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new HttpError(response.status);
  return response.text();
}

export async function collectNoFluffJobs(
  source: Source,
  rate: (vacancies: Vacancy[]) => RatedVacancy[],
  titleCheck: (title: string) => boolean,
  noteListed?: (vacancies: Vacancy[]) => void,
): Promise<RatedVacancy[]> {
  const byId = new Map<string, { id: string; vacancy: Vacancy; conditions: string }>();
  for (const address of [source.url, ...(source.extraUrls ?? [])]) {
    const criteria = new URL(address).searchParams.get("criteria") ?? "";
    // Searches overlap: a tech lead post may also be a senior front-end one.
    for (const entry of parseNoFluffJobsSearch(source, await search(criteria))) byId.set(entry.id, entry);
  }
  const entries = [...byId.values()];
  noteListed?.(entries.map((entry) => entry.vacancy));

  const skipped = entries.filter(({ vacancy }) => !titleCheck(vacancy.title)).map(({ vacancy }) => vacancy);
  if (skipped.length) rate(skipped);

  const enriched: Vacancy[] = [];
  for (const [index, { id, vacancy, conditions: line }] of entries.filter(({ vacancy }) => titleCheck(vacancy.title)).entries()) {
    if (index > 0) await new Promise((resolve) => setTimeout(resolve, detailPauseMs));
    try {
      const detail = JSON.parse(await fetchText(`https://nofluffjobs.com/api/posting/${encodeURIComponent(id)}`)) as NfjDetail;
      enriched.push({ ...vacancy, snippet: [line, formatNoFluffJobsDetail(detail)].filter(Boolean).join("\n\n").slice(0, maxSnippetLength) });
    } catch {
      enriched.push(vacancy);
    }
  }
  return rate(enriched);
}
