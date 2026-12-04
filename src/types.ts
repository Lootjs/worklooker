/** A stable slug controlled by this project's source registry. */
export type SourceId = string;

export interface Source {
  id: SourceId;
  name: string;
  /** Employer name for single-company career sites; used when a vacancy has none of its own. */
  company?: string;
  url: string;
  /** Further listing pages or searches on the same source, collected after `url`. */
  extraUrls?: string[];
  /** Wait for this selector when the listing is rendered after page load. */
  waitForSelector?: string;
  /** Structured listing cards; without it, every matching link is a candidate. */
  card?: {
    item: string;
    /**
     * Link whose text is the vacancy title and whose href is the vacancy URL.
     * When the card itself is a link, this is just the title element inside it.
     */
    title: string;
    company?: string;
  };
  /**
   * The listing only has short metadata; the full description is on the
   * vacancy page under this selector. Fetched only for vacancies that already
   * pass the profile filter, then rated again with the full text.
   */
  detailDescription?: string;
  /** Telegram previews where vacancy entries are labelled links inside messages. */
  telegramVacancyLinks?: boolean;
  /**
   * How to read the source; without it the listing is rendered in a browser.
   * - `json-ld`: listings and vacancy pages carry schema.org JSON-LD
   *   (`ItemList`, `JobPosting`), read over plain HTTP. Listing pages stop at
   *   the first empty one.
   * - `rss`: `url` is an RSS feed whose items hold the full description.
   * - `tribe`: Tribe's own public JSON API (see `src/tribe.ts`).
   * - `tilda-feed`: `url` is a Tilda Feeds API URL (see `src/tilda.ts`).
   * - `peopleforce`: a PeopleForce career site's `.json` pages (see `src/peopleforce.ts`).
   * - `greenhouse`: `url` and `extraUrls` are Greenhouse Job Board API URLs (see `src/greenhouse.ts`).
   * - `ashby`: `url` is an Ashby job posting API URL (see `src/ashby.ts`).
   * - `pinpoint`: `url` is a Pinpoint `postings.json` feed URL (see `src/pinpoint.ts`).
   * - `lever`: `url` is a Lever postings API URL (see `src/lever.ts`).
   * - `workable`: `url` is a Workable widget API URL (see `src/workable.ts`).
   * - `smartrecruiters`: `url` is a SmartRecruiters postings API URL (see `src/smartrecruiters.ts`).
   * - `getmatch`: Getmatch's public `/api/offers` JSON API (see `src/getmatch.ts`).
   * - `himalayas`: `url` and `extraUrls` are Himalayas search API URLs (see `src/himalayas.ts`).
   * - `hh`: `url` is an hh.ru or hh.kz search page, searched by the profile's roles (see `src/hh.ts`).
   * - `remoteok`: `url` is Remote OK's public JSON API (see `src/remoteok.ts`).
   * - `nofluffjobs`: `url` and `extraUrls` are No Fluff Jobs searches, `?criteria=` as on the site (see `src/nofluffjobs.ts`).
   * - `oneremotejobs`: OneRemoteJobs' JSON API, searched by the profile's roles (see `src/oneremotejobs.ts`).
   * All of them ignore `card` and `detailDescription`.
   */
  format?: "json-ld" | "rss" | "tribe" | "tilda-feed" | "peopleforce" | "greenhouse" | "ashby" | "pinpoint" | "lever" | "workable" | "smartrecruiters" | "getmatch" | "himalayas" | "hh" | "remoteok" | "nofluffjobs" | "oneremotejobs";
  /** The supplied URLs already select remote vacancies where the source supports it. */
  remoteByDefault: boolean;
  /**
   * A feed of posts, such as a Telegram channel: posts stay after the vacancy
   * closes, so vacancies older than the profile's `maxAgeDays` are dropped.
   * Career boards list only open vacancies and keep long-open ones.
   */
  keepsClosedPosts?: boolean;
  /**
   * The source lists all currently open roles (a company career board, not a
   * paginated search). A liked vacancy missing from a successful run is marked closed.
   */
  tracksOpenings?: boolean;
  /**
   * RSS only: item titles also name the employer, in one of these shapes —
   * "Company: Role" (We Work Remotely), "Role at Company" (RemoteFirstJobs) or
   * "Role в Company, city, віддалено" (DOU, where the tail goes to conditions).
   */
  companyInTitle?: "company: role" | "role at company" | "role в company";
  /** Paths which identify a vacancy detail link on this particular source. */
  vacancyPathPatterns: RegExp[];
}

export interface Vacancy {
  source: SourceId;
  sourceName: string;
  title: string;
  /** Person or channel account that published the vacancy, when detectable. */
  author?: string;
  company?: string;
  url: string;
  snippet: string;
  remoteByDefault: boolean;
  /**
   * Work format from the source's structured data: true for remote, false for
   * hybrid or on-site. Absent when the source does not say, and then the
   * matcher looks for remote wording in the text.
   */
  remote?: boolean;
  /**
   * Countries applicants may work from, when the source lists them (in its
   * own English names). Empty or absent: anywhere.
   */
  allowedCountries?: string[];
  /** When the last collection saw it. */
  fetchedAt: string;
  /**
   * When it was published: from the source when it says (`"source"`),
   * otherwise when Worklooker first collected it (`"collector"`).
   */
  publishedAt?: string;
  publishedAtSource?: "source" | "collector";
}

export interface RatedVacancy extends Vacancy {
  score: number;
  reasons: string[];
}
