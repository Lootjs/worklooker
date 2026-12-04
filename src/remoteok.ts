import { sourcePublished } from "./dates.js";
import { fetchText } from "./http.js";
import { htmlToText } from "./text.js";
import type { Source, Vacancy } from "./types.js";
import { isVacancyUrl, sourceVacancy } from "./vacancy.js";

/**
 * Remote OK through its public JSON API: one request returns the latest ~100
 * vacancies with full descriptions. The first element is the API's terms, not
 * a vacancy: link to the vacancy on Remote OK and name Remote OK as the source
 * — the card links to the remoteok.com page and shows the source name.
 * `location` is a region such as "US Only" or "Worldwide"; the matcher's
 * country checks read it from the conditions line.
 */

interface RemoteOkJob {
  id?: string;
  position?: string;
  company?: string;
  description?: string;
  location?: string;
  tags?: string[];
  salary_min?: number;
  salary_max?: number;
  date?: string;
  url?: string;
}

function conditions(job: RemoteOkJob): string {
  const salary = job.salary_min || job.salary_max
    ? `USD ${[job.salary_min, job.salary_max].filter(Boolean).join("–")}`
    : undefined;
  const tags = (job.tags ?? []).filter(Boolean).join(", ");
  return ["Remote", job.location?.trim() ? `Region: ${job.location.trim()}` : "Region: Worldwide", salary, tags].filter(Boolean).join(" · ");
}

export function parseRemoteOk(source: Source, json: string): Vacancy[] {
  const items = JSON.parse(json) as RemoteOkJob[];
  return items.flatMap((job) => {
    const title = job.position?.trim();
    if (!job.id || !title || !job.url) return [];
    const url = new URL(job.url);
    if (!isVacancyUrl(source, url)) return [];
    return [sourceVacancy(source, {
      title,
      ...(job.company?.trim() ? { company: job.company.trim() } : {}),
      url: url.href,
      snippet: [conditions(job), htmlToText(job.description ?? "")].filter(Boolean).join("\n\n"),
      remote: true,
      ...sourcePublished(job.date),
    })];
  });
}

export async function scrapeRemoteOk(source: Source): Promise<Vacancy[]> {
  return parseRemoteOk(source, await fetchText(source.url));
}
