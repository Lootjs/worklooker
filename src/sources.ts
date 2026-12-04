import { readLocalConfig } from "./local-config.js";
import { ashbyBoardUrl } from "./ashby.js";
import { greenhouseBoardUrl } from "./greenhouse.js";
import { leverBoardUrl } from "./lever.js";
import { noFluffJobsSearch } from "./nofluffjobs.js";
import { pinpointBoardUrl } from "./pinpoint.js";
import { smartRecruitersBoardUrl } from "./smartrecruiters.js";
import { tildaFeedUrl } from "./tilda.js";
import { workableBoardUrl } from "./workable.js";
import type { Source } from "./types.js";

export function telegramSource(id: string, name: string, handle: string, remoteByDefault = false): Source {
  return {
    id,
    name,
    // The /s/ preview is public and exposes individual message links for collection.
    url: `https://t.me/s/${handle}`,
    remoteByDefault,
    keepsClosedPosts: true,
    // Telegram's preview page uses /s/channel, while its message permalink is
    // /channel/message-id. Keep the permalink, not an arbitrary outbound link.
    vacancyPathPatterns: [new RegExp(`^/(?:s/)?${handle}/\\d+$`)],
  };
}

/**
 * A Built In job search, read from the JSON-LD in its server-rendered pages.
 * `search` is the path and query after builtin.com, as in the browser's address
 * bar. Pages hold 25 vacancies (10 for a company filter); reading stops at the
 * first empty page, so `pages` is only an upper bound.
 */
function builtInSource(id: string, name: string, search: string, pages = 10): Source {
  const url = new URL(search, "https://builtin.com");
  const page = (number: number) => {
    const pageUrl = new URL(url);
    pageUrl.searchParams.set("page", String(number));
    return pageUrl.href;
  };
  return {
    id,
    name,
    url: url.href,
    extraUrls: Array.from({ length: pages - 1 }, (_, index) => page(index + 2)),
    format: "json-ld",
    remoteByDefault: true,
    vacancyPathPatterns: [/^\/job\/[^/]+\/\d+$/],
  };
}

/**
 * A Teamtailor career site, read from its RSS feed: one request returns every
 * opening with its full description, remote status and location.
 */
export function teamtailorSource(id: string, name: string, origin: string): Source {
  return {
    id,
    name,
    company: name,
    url: new URL("/jobs.rss", origin).href,
    format: "rss",
    remoteByDefault: false,
    tracksOpenings: true,
    vacancyPathPatterns: [/^\/jobs\/\d+-/],
  };
}

/** A PeopleForce career site, read from its `.json` pages; `origin` is the company's subdomain. */
export function peopleforceSource(id: string, name: string, origin: string): Source {
  return {
    id,
    name,
    company: name,
    url: new URL("/careers", origin).href,
    format: "peopleforce",
    remoteByDefault: false,
    tracksOpenings: true,
    vacancyPathPatterns: [/^\/careers\/v\/\d+-/],
  };
}

/**
 * A company's vacancies on Habr Career; `company` is the alias in
 * career.habr.com/companies/<alias>. Recruiting agencies often publish here
 * rather than on their own sites.
 */
export function habrCareerSource(id: string, name: string, company: string): Source {
  const listing = `https://career.habr.com/companies/${company}/vacancies`;
  return {
    id,
    name,
    url: listing,
    // A company page holds 25 cards; further pages are empty for most companies.
    extraUrls: [2, 3].map((page) => `${listing}?page=${page}`),
    card: { item: ".vacancy-card", title: "a.vacancy-card__title-link", company: ".vacancy-card__company" },
    detailDescription: ".vacancy-description__text",
    remoteByDefault: false,
    tracksOpenings: true,
    vacancyPathPatterns: [/^\/vacancies\/\d+$/],
  };
}

/**
 * A company's Greenhouse job boards, by their tokens (boards.greenhouse.io/<token>,
 * or "board":{"token":…} in a careers page that embeds them). Read through
 * Greenhouse's public Job Board API.
 */
export function greenhouseSource(id: string, name: string, boards: string[], vacancyPath: RegExp): Source {
  const [first, ...rest] = boards.map(greenhouseBoardUrl);
  return { id, name, company: name, url: first, extraUrls: rest, format: "greenhouse", remoteByDefault: false, tracksOpenings: true, vacancyPathPatterns: [vacancyPath] };
}

/** A company's Ashby job board, by the slug in jobs.ashbyhq.com/<slug>. */
export function ashbySource(id: string, name: string, slug: string): Source {
  return {
    id,
    name,
    company: name,
    url: ashbyBoardUrl(slug),
    format: "ashby",
    remoteByDefault: false,
    tracksOpenings: true,
    vacancyPathPatterns: [new RegExp(`^/${slug}/[0-9a-f-]{36}$`, "i")],
  };
}

/** A company's Pinpoint job board, by the subdomain in <slug>.pinpointhq.com. */
export function pinpointSource(id: string, name: string, slug: string, company = name): Source {
  return {
    id,
    name,
    company,
    url: pinpointBoardUrl(slug),
    format: "pinpoint",
    remoteByDefault: false,
    tracksOpenings: true,
    vacancyPathPatterns: [/^\/(?:[a-z]{2}\/)?(?:postings|jobs)\/[\w-]+$/i],
  };
}

/** A company's Lever job board, by the slug in jobs.lever.co/<slug>. */
export function leverSource(id: string, name: string, slug: string): Source {
  return {
    id,
    name,
    company: name,
    url: leverBoardUrl(slug),
    format: "lever",
    remoteByDefault: false,
    tracksOpenings: true,
    vacancyPathPatterns: [new RegExp(`^/${slug}/[0-9a-f-]{36}$`, "i")],
  };
}

/** A company's Workable job board, by the slug in apply.workable.com/<slug>. */
export function workableSource(id: string, name: string, slug: string): Source {
  return {
    id,
    name,
    company: name,
    url: workableBoardUrl(slug),
    format: "workable",
    remoteByDefault: false,
    tracksOpenings: true,
    vacancyPathPatterns: [/^\/(?:[^/]+\/)?j\/[A-Z0-9]+$/i],
  };
}

/** A company's SmartRecruiters board, by the identifier in jobs.smartrecruiters.com/<id>. */
export function smartRecruitersSource(id: string, name: string, identifier: string): Source {
  return {
    id,
    name,
    company: name,
    url: smartRecruitersBoardUrl(identifier),
    format: "smartrecruiters",
    remoteByDefault: false,
    tracksOpenings: true,
    vacancyPathPatterns: [new RegExp(`^/${identifier}/\\d+`, "i")],
  };
}

export const sources: Source[] = [
  {
    id: "getmatch",
    name: "Getmatch",
    url: "https://getmatch.ru/vacancies?l=remote",
    format: "getmatch",
    remoteByDefault: true,
    vacancyPathPatterns: [/^\/vacancies\/\d+/],
  },
  {
    id: "geekjob",
    name: "GeekJob",
    url: "https://geekjob.ru/vacancies",
    // The newest feed pages plus searches, because the feed is mostly unrelated roles.
    extraUrls: [
      ...[2, 3, 4, 5].map((page) => `https://geekjob.ru/vacancies/${page}`),
      ...["frontend", "фронтенд", "vue"].map((query) => `https://geekjob.ru/vacancies?qs=${encodeURIComponent(query)}`),
    ],
    card: { item: "#serplist li.collection-item", title: ".vacancy-name a", company: ".company-name a" },
    detailDescription: "#vacancy-description",
    remoteByDefault: false,
    vacancyPathPatterns: [/^\/vacancy\/[0-9a-f]{24}$/],
  },
  {
    id: "remocate",
    name: "Remocate",
    url: "https://www.remocate.app/?workType=remote",
    card: { item: 'a[href^="/jobs/"]', title: "h2", company: "h2 + p" },
    remoteByDefault: true,
    vacancyPathPatterns: [/^\/jobs\//],
  },
  telegramSource("dev-connectablejobs", "Dev Connectable Jobs", "dev_connectablejobs"),
  telegramSource("jobfortm", "Job for IT-TOP", "jobfortm"),
  telegramSource("young-relocate", "Relocate", "young_relocate"),
  telegramSource("opento-dev", "Dev Jobs", "opento_dev"),
  telegramSource("remote-jobs-relocate", "Remote Jobs Relocate", "remote_jobs_relocate"),
  pinpointSource("tabby", "Tabby careers", "tabby", "Tabby"),
  {
    id: "uzum",
    name: "Uzum careers",
    company: "Uzum",
    url: "https://people.uzum.com/career/ru/vacancies",
    remoteByDefault: false,
    tracksOpenings: true,
    vacancyPathPatterns: [/^\/career\/ru\/vacancies\//, /\/vacanc/],
  },
  {
    id: "emex",
    name: "EMEX careers",
    company: "EMEX",
    url: "https://emex.huntflow.io/",
    remoteByDefault: false,
    tracksOpenings: true,
    vacancyPathPatterns: [/\/vacanc/, /\/jobs?\//],
  },
  {
    id: "plata",
    name: "Plata careers",
    company: "Plata",
    // One page lists every opening; the cards are rendered after page load.
    url: "https://plata.careers/vacancy",
    waitForSelector: 'a[href*="/vacancy/details?id="]',
    // Each card is the link; its metadata line says "Remote Work" for remote roles.
    card: { item: 'a[href*="/vacancy/details?id="]', title: "h3" },
    detailDescription: ".content",
    remoteByDefault: false,
    tracksOpenings: true,
    vacancyPathPatterns: [/^\/vacancy\/details$/],
  },
  { ...builtInSource("snoonu", "Snoonu", "/jobs/remote?companyId=198996&allLocations=true"), company: "Snoonu", tracksOpenings: true },
  // Built In searches: remote front-end roles, and engineering managers, whom
  // the front-end category misses. The profile filter decides the rest.
  builtInSource("builtin-frontend", "Built In: Front End", "/jobs/remote/dev-engineering/front-end"),
  builtInSource("builtin-engineering-manager", "Built In: Engineering Manager", "/jobs/remote/dev-engineering?search=engineering%20manager&allLocations=true"),
  teamtailorSource("made-of-storm", "Made of Storm", "https://talent.madeofstormcareers.com"),
  {
    id: "tribe",
    name: "Tribe",
    company: "Tribe",
    url: "https://tribe.com.cy/jobs",
    format: "tribe",
    remoteByDefault: false,
    tracksOpenings: true,
    vacancyPathPatterns: [/^\/jobs\/\d+$/],
  },
  {
    id: "lucky-hunter",
    name: "Lucky Hunter",
    // The site shows a loader while its script fetches this Tilda feed; read
    // the feed directly. Its id is in the getfeed request on /jobs.
    url: tildaFeedUrl("768227718941"),
    format: "tilda-feed",
    remoteByDefault: false,
    tracksOpenings: true,
    vacancyPathPatterns: [/^\/jobs\/[\w-]+$/],
  },
  peopleforceSource("altegio", "Altegio", "https://altegio.peopleforce.io"),
  // Employ City has an empty vacancies section on its own site and posts on Habr Career.
  habrCareerSource("employ-city", "Employ City", "employcity"),
  {
    id: "wisebits",
    name: "Wisebits",
    company: "Wisebits",
    // The home page lists bare titles; each vacancy page has a JobPosting.
    url: "https://wisebits.com/",
    format: "json-ld",
    remoteByDefault: false,
    tracksOpenings: true,
    vacancyPathPatterns: [/^\/vacancies\/\d+-/],
  },
  // One board per hiring country; the same role repeats on most of them.
  greenhouseSource(
    "fundraise-up",
    "Fundraise Up",
    ["usa", "uk", "armenia", "cyprus", "georgia", "poland", "portugal", "serbia", "spain", "turkey"].map((country) => `fundraiseup-${country}`),
    /^\/careers\/\d+\/?$/,
  ),
  // wargaming.com/careers lists the openings of this board, one copy per office.
  greenhouseSource("wargaming", "Wargaming", ["wargamingen"], /^\/wargamingen\/jobs\/\d+$/),
  ashbySource("clickhouse", "ClickHouse", "clickhouse"),
  // Ashby boards picked for remote engineering roles open to Europe or worldwide.
  ashbySource("n8n", "n8n", "n8n"),
  ashbySource("linear", "Linear", "linear"),
  ashbySource("elevenlabs", "ElevenLabs", "elevenlabs"),
  ashbySource("railway", "Railway", "railway"),
  ashbySource("deepnote", "Deepnote", "deepnote"),
  // preply.com/en/careers lists the openings of this board.
  ashbySource("preply", "Preply", "preply"),
  leverSource("spotify", "Spotify", "spotify"),
  // Curated from the supplied catalogue: broad enough for leadership roles,
  // while the profile matcher still rejects non-remote and junior posts.
  telegramSource("it-vakansii-udalenka", "IT & Digital — Remote and Office", "it_vakansii_udalenka"),
  telegramSource("remocate-channel", "Remocate channel", "evacuatejobs", true),
  telegramSource("lenkep", "IT Work: Serbia and Remote", "youritjob", true),
  telegramSource("remote-jobs", "Remote Jobs", "remotejobss", true),
  telegramSource("jobgeeks", "Top IT Jobs", "jobGeeks"),
  telegramSource("digital-club-jobs", "Digital Club Jobs", "digitalclubjobs"),
  telegramSource("zarubezhom-jobs", "Работа за рубежом", "zarubezhom_jobs"),
  telegramSource("geekjobs", "GeekJobs", "geekjobs"),
  telegramSource("devkz-jobs", "DevKZ Jobs", "devkz_jobs"),
  {
    ...telegramSource("javascript-jobs-feed", "JavaScript Jobs", "javascript_jobs_feed"),
    telegramVacancyLinks: true,
    vacancyPathPatterns: [/^\/javascript_jobs\/\d+$/],
  },
  {
    // One feed per category; regions such as "Anywhere in the World" come with each item.
    id: "weworkremotely",
    name: "We Work Remotely",
    url: "https://weworkremotely.com/categories/remote-full-stack-programming-jobs.rss",
    extraUrls: ["remote-front-end-programming-jobs", "remote-management-and-finance-jobs"].map((category) => `https://weworkremotely.com/categories/${category}.rss`),
    format: "rss",
    companyInTitle: "company: role",
    remoteByDefault: true,
    vacancyPathPatterns: [/^\/remote-jobs\/[\w-]+$/],
  },
  {
    // One feed per category, the newest 100 each; titles read "Role at Company".
    id: "remotefirstjobs",
    name: "RemoteFirstJobs",
    url: "https://remotefirstjobs.com/rss/jobs/software-development.rss",
    extraUrls: ["react", "senior"].map((category) => `https://remotefirstjobs.com/rss/jobs/${category}.rss`),
    format: "rss",
    companyInTitle: "role at company",
    remoteByDefault: true,
    vacancyPathPatterns: [/^\/companies\/[\w-]+\/jobs\/[\w-]+$/],
  },
  {
    // The latest ~100 vacancies; most are "US Only", which the USA check drops.
    id: "remoteok",
    name: "Remote OK",
    url: "https://remoteok.com/api",
    format: "remoteok",
    remoteByDefault: true,
    vacancyPathPatterns: [/^\/remote-jobs\/[\w-]+$/],
  },
  {
    // Remote-only feeds of the categories close to the profile, 25 newest each;
    // titles read "Role в Company, city, віддалено".
    id: "dou",
    name: "DOU",
    url: "https://jobs.dou.ua/vacancies/feeds/?category=Front%20End&remote",
    extraUrls: ["Engineering%20Manager", "C-level"].map((category) => `https://jobs.dou.ua/vacancies/feeds/?category=${category}&remote`),
    format: "rss",
    companyInTitle: "role в company",
    remoteByDefault: true,
    vacancyPathPatterns: [/^\/companies\/[\w-]+\/vacancies\/\d+\/?$/],
  },
  {
    // Remote-only feeds by primary keyword; the employer is not in the feed.
    id: "djinni",
    name: "Djinni",
    url: "https://djinni.co/jobs/rss/?primary_keyword=JavaScript&employment=remote",
    extraUrls: ["Fullstack", "Lead", "CTO", "Engineering+Manager"].map((keyword) => `https://djinni.co/jobs/rss/?primary_keyword=${keyword}&employment=remote`),
    format: "rss",
    remoteByDefault: true,
    vacancyPathPatterns: [/^\/jobs\/\d+-[\w-]+\/?$/],
  },
  {
    // Senior front-end and full-stack, plus leadership titles; mostly Polish employers.
    id: "nofluffjobs",
    name: "No Fluff Jobs",
    url: noFluffJobsSearch("remote category=frontend,fullstack seniority=senior,expert"),
    extraUrls: ["remote engineering manager", "remote tech lead"].map(noFluffJobsSearch),
    format: "nofluffjobs",
    remoteByDefault: false,
    vacancyPathPatterns: [/^\/job\/[\w-]+$/],
  },
  {
    // Searched by the profile's English roles; vacancies link to the employer's own board.
    id: "oneremotejobs",
    name: "OneRemoteJobs",
    url: "https://oneremotejobs.com/remote-jobs",
    format: "oneremotejobs",
    remoteByDefault: false,
    vacancyPathPatterns: [/^\/.+/],
  },
  {
    // Searched by the profile's English target roles; each vacancy lists the countries it accepts.
    id: "himalayas",
    name: "Himalayas",
    url: "https://himalayas.app/jobs",
    format: "himalayas",
    remoteByDefault: true,
    vacancyPathPatterns: [/^\/companies\/[\w-]+\/jobs\/[\w-]+$/],
  },
  {
    // Listings carry titles only; matching titles get their vacancy page read for the rest.
    id: "hirehi",
    name: "HireHi",
    url: "https://hirehi.ru/vacancies/cto",
    extraUrls: ["https://hirehi.ru/vacancies/frontend", "https://hirehi.ru/head-jobs", "https://hirehi.ru/lead-jobs", "https://hirehi.ru/remote-jobs"],
    format: "json-ld",
    remoteByDefault: false,
    vacancyPathPatterns: [/^\/[a-z-]+\/[\w-]+-\d+$/],
  },
  {
    // Searched by the profile's roles in the title, remote only; cards carry short snippets, not full text.
    id: "hh",
    name: "hh.kz",
    url: "https://hh.kz/search/vacancy",
    format: "hh",
    remoteByDefault: true,
    vacancyPathPatterns: [/^\/vacancy\/\d+$/],
  },
];

/** Sources to collect now: all configured ones minus those disabled locally. */
export function enabledSources(): Source[] {
  const disabled = new Set(readLocalConfig().disabledSources ?? []);
  return sources.filter((source) => !disabled.has(source.id));
}

export function isSourceEnabled(id: string): boolean {
  return !(readLocalConfig().disabledSources ?? []).includes(id);
}

/** A public Telegram channel, read from its web preview at t.me/s/<channel>. */
export function isTelegramChannel(source: Source): boolean {
  const url = new URL(source.url);
  return url.hostname === "t.me" && url.pathname.startsWith("/s/");
}

/** A private chat with a bot needs a local MTProto user session, not web scraping. */
export const wantApplyBotSource: Source = {
  id: "wantapply-bot",
  name: "WantApply bot",
  url: "https://t.me/wantapply_bot",
  remoteByDefault: false,
  keepsClosedPosts: true,
  vacancyPathPatterns: [],
};

/**
 * A public Telegram group, read through the user's MTProto session: groups
 * have no web preview at t.me/s/. Posts link to t.me/<group>/<message-id>.
 */
export function telegramGroupSource(id: string, name: string, handle: string): Source {
  return {
    id,
    name,
    url: `https://t.me/${handle}`,
    remoteByDefault: false,
    keepsClosedPosts: true,
    vacancyPathPatterns: [new RegExp(`^/${handle}/\\d+$`)],
  };
}

/** Groups collected only when the user has logged in with `pnpm telegram:login`. */
export const telegramGroupSources: Source[] = [
  // Vacancies and résumés mixed, about a hundred posts a day; résumés are skipped.
  telegramGroupSource("jobs-it", "Jobs_IT", "jobs_it"),
];

/** Free-text posts from Telegram, a channel preview or a group: company is guessed from the text. */
export function isTelegramPostSource(source: Source): boolean {
  return isTelegramChannel(source) || telegramGroupSources.includes(source);
}

/** Every source Worklooker knows, including those read through the user's Telegram session. */
export const allSources: Source[] = [...sources, wantApplyBotSource, ...telegramGroupSources];

/** Ids of known sources the user has not switched off; their undecided cards stay queued. */
export function activeSourceIds(): Set<string> {
  const disabled = new Set(readLocalConfig().disabledSources ?? []);
  return new Set(allSources.filter((source) => !disabled.has(source.id)).map((source) => source.id));
}
