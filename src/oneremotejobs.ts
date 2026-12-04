import { sourcePublished } from "./dates.js";
import { himalayasQueries } from "./himalayas.js";
import { fetchText } from "./http.js";
import type { Source, Vacancy } from "./types.js";
import { isVacancyUrl, mergeByTitle, sourceVacancy } from "./vacancy.js";

/**
 * OneRemoteJobs, an aggregator of remote openings from company job boards
 * (Ashby, Lever, Greenhouse and others), through the JSON API its site uses:
 * `latest-jobposts?search=` returns up to 100 matching openings with title,
 * company, location, tags and salary, but no description. A vacancy links to
 * the employer's own posting, since the site has no vacancy pages of its own.
 * The queries are the profile's English target roles, as for Himalayas.
 */

interface OneRemoteJob {
  id?: number;
  created_at?: string;
  job_title?: string;
  company_name?: string;
  apply_url?: string;
  tags?: string[];
  location?: string;
  salary?: string;
}

export function oneRemoteJobsSearchUrl(query: string): string {
  const url = new URL("https://oneremotejobs.com/api/jobposts/latest-jobposts");
  url.search = new URLSearchParams({ page: "0", ...(query ? { search: query } : {}) }).toString();
  return url.href;
}

/** The employer's posting without the aggregator's tracking parameters. */
function postingUrl(raw: string): URL {
  const url = new URL(raw);
  for (const key of [...url.searchParams.keys()]) if (/^utm_|^ref$/.test(key)) url.searchParams.delete(key);
  return url;
}

/**
 * Employers post one opening per city or country ("Remote - Canada", "Remote -
 * USA"): copies with the same title and company become one vacancy listing
 * every location, so the USA check drops it only when every copy is in the US.
 */
export function parseOneRemoteJobs(source: Source, responses: string[]): Vacancy[] {
  const jobs = responses.flatMap((json) => {
    const { main, external } = JSON.parse(json) as { main?: OneRemoteJob[]; external?: OneRemoteJob[] };
    return [...(main ?? []), ...(external ?? [])];
  });
  // Queries overlap; the same opening comes back from several of them.
  const unique = [...new Map(jobs.filter((job) => job.job_title?.trim() && job.apply_url).map((job) => [job.id ?? job.apply_url, job])).values()];
  return mergeByTitle(
    unique,
    (job) => `${job.job_title} @ ${job.company_name ?? ""}`,
    (job) => (job.location?.trim() ? [job.location.trim()] : []),
  ).flatMap(({ job, locations }) => {
    const url = postingUrl(job.apply_url!);
    if (!isVacancyUrl(source, url)) return [];
    return [sourceVacancy(source, {
      title: job.job_title!.trim(),
      ...(job.company_name?.trim() ? { company: job.company_name.trim() } : {}),
      url: url.href,
      // The site is for remote work, yet some locations are offices ("London"):
      // the matcher looks for "Remote" in this line instead of trusting the site.
      snippet: [locations.length ? `Location: ${locations.join("; ")}` : undefined, job.salary?.trim(), (job.tags ?? []).join(", ") || undefined].filter(Boolean).join(" · "),
      ...sourcePublished(job.created_at),
    })];
  });
}

export async function scrapeOneRemoteJobs(source: Source, roles: string[]): Promise<Vacancy[]> {
  const queries = himalayasQueries(roles);
  const responses: string[] = [];
  for (const searchUrl of queries.length ? queries.map(oneRemoteJobsSearchUrl) : [oneRemoteJobsSearchUrl("")]) {
    responses.push(await fetchText(searchUrl));
  }
  return parseOneRemoteJobs(source, responses);
}
