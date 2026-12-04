import { chromium, type Browser } from "playwright";
import { scrapeAshby } from "./ashby.js";
import { isStale } from "./dates.js";
import { collectGetmatch } from "./getmatch.js";
import { scrapeGreenhouse } from "./greenhouse.js";
import { readProfile } from "./local-config.js";
import { createRater, createTitleCheck } from "./match.js";
import { scrapeHh } from "./hh.js";
import { scrapeHimalayas } from "./himalayas.js";
import { scrapeLever } from "./lever.js";
import { collectNoFluffJobs } from "./nofluffjobs.js";
import { scrapeOneRemoteJobs } from "./oneremotejobs.js";
import { scrapePeopleForce } from "./peopleforce.js";
import { scrapePinpoint } from "./pinpoint.js";
import { scrapeRemoteOk } from "./remoteok.js";
import { scrapeRss } from "./rss.js";
import { scrapeSource, withDetailDescriptions } from "./scrape.js";
import { collectSmartRecruiters } from "./smartrecruiters.js";
import { planCollection } from "./collection-plan.js";
import { SourceTally, readSourceReports, saveSourceReport, type SourceReport } from "./source-reports.js";
import { activeSourceIds, enabledSources, isSourceEnabled, telegramGroupSources, wantApplyBotSource } from "./sources.js";
import { mergeSourceVacancies, pruneInactiveSources } from "./store.js";
import { collectJsonLd } from "./structured-data.js";
import { notifyTelegramSavedMessages, scrapeTelegramGroup, scrapeWantApplyBot, telegramSessionIsReady } from "./telegram.js";
import { scrapeTildaFeed } from "./tilda.js";
import { scrapeTribe } from "./tribe.js";
import { collectWorkable } from "./workable.js";
import type { RatedVacancy, Source, Vacancy } from "./types.js";

/** A source that could not be collected, and why. */
export interface CollectionError {
  sourceId: string;
  sourceName: string;
  message: string;
}

export interface CollectionResult {
  vacancies: RatedVacancy[];
  errors: CollectionError[];
}

/** Progress events; the API streams them to the browser as NDJSON lines. */
export type CollectionEvent =
  /** `fresh` sources were skipped; `waiting` ones are left for the next batch. */
  | { type: "start"; total: number; fresh: number; waiting: number }
  | { type: "source"; sourceId: string; sourceName: string; done: number; total: number; matched: number; added: number; error?: string }
  | { type: "done"; matched: number; added: number; errors: CollectionError[] };

type Rate = (vacancies: Vacancy[]) => RatedVacancy[];
/** What a collector may use: the shared browser, and the profile's title check, roles and field. */
interface CollectorTools {
  /** Launched on first use: a batch of HTTP-only sources never starts it. */
  browser: () => Promise<Browser>;
  titleCheck: (title: string) => boolean;
  roles: string[];
  field: string[];
  noteListed: (vacancies: Vacancy[]) => void;
}
/** Reads one source and rates what it finds; returns the vacancies that passed. */
type Collector = (source: Source, rate: Rate, tools: CollectorTools) => Promise<RatedVacancy[]>;

const readThenRate = (read: (source: Source) => Promise<Vacancy[]>): Collector => async (source, rate) => rate(await read(source));

/** How to read each kind of source; a source without `format` is rendered in the browser. */
const collectors: Record<NonNullable<Source["format"]> | "browser", Collector> = {
  rss: readThenRate(scrapeRss),
  tribe: readThenRate(scrapeTribe),
  "tilda-feed": readThenRate(scrapeTildaFeed),
  peopleforce: readThenRate(scrapePeopleForce),
  greenhouse: readThenRate(scrapeGreenhouse),
  ashby: readThenRate(scrapeAshby),
  pinpoint: readThenRate(scrapePinpoint),
  lever: readThenRate(scrapeLever),
  workable: (source, rate, { titleCheck, noteListed }) => collectWorkable(source, rate, titleCheck, noteListed),
  smartrecruiters: (source, rate, { titleCheck, noteListed }) => collectSmartRecruiters(source, rate, titleCheck, noteListed),
  getmatch: (source, rate, { titleCheck }) => collectGetmatch(source, rate, titleCheck),
  himalayas: async (source, rate, { roles }) => rate(await scrapeHimalayas(source, roles)),
  hh: async (source, rate, { roles, field }) => rate(await scrapeHh(source, roles, field)),
  remoteok: readThenRate(scrapeRemoteOk),
  nofluffjobs: (source, rate, { titleCheck, noteListed }) => collectNoFluffJobs(source, rate, titleCheck, noteListed),
  oneremotejobs: async (source, rate, { roles }) => rate(await scrapeOneRemoteJobs(source, roles)),
  // Decides itself which vacancy pages to read before rating.
  "json-ld": (source, rate, { titleCheck, noteListed }) => collectJsonLd(source, rate, titleCheck, noteListed),
  browser: async (source, rate, tools) => {
    const browser = await tools.browser();
    const matched = rate(await scrapeSource(source, browser));
    // Listing cards may hold only metadata: fetch the full description for
    // the vacancies that passed, and rate them again on the complete text.
    return source.detailDescription ? rate(await withDetailDescriptions(source, matched, browser)) : matched;
  },
};

/**
 * Formats whose answer is the employer's own list of openings: an empty one
 * means no openings. A page or channel that shows nothing is more likely a
 * captcha, a login wall or a changed layout.
 */
const trustedEmptyFormats = new Set<Source["format"]>(["rss", "tribe", "tilda-feed", "peopleforce", "greenhouse", "ashby", "pinpoint", "lever", "workable", "smartrecruiters", "getmatch", "himalayas", "hh", "nofluffjobs", "oneremotejobs"]);

function canBeEmpty(source: Source): boolean {
  // Telegram vacancy digests can be absent from an otherwise readable channel.
  return !!source.telegramVacancyLinks || trustedEmptyFormats.has(source.format);
}

/** Sources read several pages each, so cap how many run at once. */
const concurrency = 6;

async function runWithLimit(tasks: Array<() => Promise<void>>, limit: number): Promise<void> {
  let next = 0;
  async function worker(): Promise<void> {
    while (next < tasks.length) await tasks[next++]();
  }
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface CollectionOptions {
  /** Read at most this many sources, the longest-unread first. */
  batch?: number;
}

/**
 * Reads and rates a single candidate source against the active profile without
 * touching stored vacancies or reports. Used by `pnpm source:probe`.
 */
export async function probeSingleSource(source: Source): Promise<{ matched: RatedVacancy[]; report: SourceReport }> {
  const { profile } = readProfile();
  const rateVacancy = createRater(profile);
  const titleCheck = createTitleCheck(profile);
  let launched: Promise<Browser> | undefined;
  const browser = () => launched ??= chromium.launch({ headless: true });
  const tally = new SourceTally();
  const noteListed = () => {};
  const rate: Rate = (found) => found.flatMap((vacancy) => {
    if (source.keepsClosedPosts && isStale(vacancy.publishedAt, profile.maxAgeDays)) {
      tally.record(vacancy, { dropped: "stale" });
      return [];
    }
    const verdict = rateVacancy(vacancy);
    tally.record(vacancy, verdict);
    return "vacancy" in verdict ? [verdict.vacancy] : [];
  });
  try {
    const collect = collectors[source.format ?? "browser"];
    const matched = await collect(source, rate, { browser, titleCheck, roles: profile.roles, field: profile.field, noteListed });
    if (!tally.found && !canBeEmpty(source)) {
      throw new Error("источник не отдал ни одной вакансии: возможно, капча, вход или изменилась вёрстка");
    }
    matched.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
    return { matched, report: tally.report(source.id, matched.length) };
  } catch (reason) {
    return { matched: [], report: tally.report(source.id, 0, errorMessage(reason)) };
  } finally {
    if (launched) await launched.then((started) => started.close(), () => undefined);
  }
}
export async function collectVacancies(onEvent: (event: CollectionEvent) => void = () => {}, { batch }: CollectionOptions = {}): Promise<CollectionResult> {
  // Read per run, so profile edits apply without restarting the server.
  const { profile, isExample } = readProfile();
  if (isExample) console.warn("Профиль не настроен: используется worklooker.example.json. Создайте worklooker.local.json (см. README).");
  const rateVacancy = createRater(profile);
  const titleCheck = createTitleCheck(profile);
  let launched: Promise<Browser> | undefined;
  const browser = () => launched ??= chromium.launch({ headless: true });
  try {
    const candidates: Array<{ id: string; source: Source; collect: Collector }> = enabledSources().map((source) => ({ id: source.id, source, collect: collectors[source.format ?? "browser"] }));
    // Read through the user's own Telegram account, so only after `pnpm telegram:login`.
    if (await telegramSessionIsReady()) {
      // The bot chat is the user's own account: an empty chat is genuinely empty.
      if (isSourceEnabled(wantApplyBotSource.id)) candidates.push({ id: wantApplyBotSource.id, source: wantApplyBotSource, collect: readThenRate(scrapeWantApplyBot) });
      for (const group of telegramGroupSources.filter((source) => isSourceEnabled(source.id))) {
        candidates.push({ id: group.id, source: group, collect: readThenRate(scrapeTelegramGroup) });
      }
    }
    const reports = await readSourceReports();
    const { due: tasks, fresh, waiting } = planCollection(candidates, (id) => reports[id]?.collectedAt, { batch });
    onEvent({ type: "start", total: tasks.length, fresh, waiting });

    const errors: CollectionError[] = [];
    const vacancies: RatedVacancy[] = [];
    const newlyAdded: RatedVacancy[] = [];
    let done = 0;
    let added = 0;
    await runWithLimit(tasks.map(({ source, collect }) => async () => {
      let matched: RatedVacancy[] = [];
      let error: string | undefined;
      let sourceAdded = 0;
      // Every verdict is counted, so the sources view can explain what was filtered out.
      const tally = new SourceTally();
      const openUrls = new Set<string>();
      const noteListed = (listed: Vacancy[]) => {
        for (const item of listed) openUrls.add(item.url);
      };
      const rate: Rate = (found) => {
        noteListed(found);
        return found.flatMap((vacancy) => {
          if (source.keepsClosedPosts && isStale(vacancy.publishedAt, profile.maxAgeDays)) {
            tally.record(vacancy, { dropped: "stale" });
            return [];
          }
          const verdict = rateVacancy(vacancy);
          tally.record(vacancy, verdict);
          return "vacancy" in verdict ? [verdict.vacancy] : [];
        });
      };
      try {
        matched = await collect(source, rate, { browser, titleCheck, roles: profile.roles, field: profile.field, noteListed });
        // Merging an empty list would clear the source's queue; keep it and say why instead.
        if (!tally.found && source !== wantApplyBotSource && !canBeEmpty(source)) {
          throw new Error("источник не отдал ни одной вакансии: возможно, капча, вход или изменилась вёрстка");
        }
        const merged = await mergeSourceVacancies(source.id, matched, source.tracksOpenings ? { openUrls } : {});
        sourceAdded = merged.added;
        newlyAdded.push(...merged.addedVacancies);
      } catch (reason) {
        matched = [];
        error = errorMessage(reason);
        errors.push({ sourceId: source.id, sourceName: source.name, message: error });
      }
      // A report that fails to save must not fail the collection.
      await saveSourceReport(tally.report(source.id, sourceAdded, error)).catch((reason) => console.warn(`Отчёт источника ${source.name} не сохранён: ${errorMessage(reason)}`));
      vacancies.push(...matched);
      added += sourceAdded;
      done += 1;
      onEvent({ type: "source", sourceId: source.id, sourceName: source.name, done, total: tasks.length, matched: matched.length, added: sourceAdded, ...(error ? { error } : {}) });
    }), concurrency);

    // Undecided cards of removed or switched-off sources leave the queue.
    await pruneInactiveSources(activeSourceIds());
    await notifyTelegramSavedMessages(newlyAdded).catch((reason) => console.warn(`Уведомление в Telegram не отправлено: ${errorMessage(reason)}`));
    vacancies.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
    onEvent({ type: "done", matched: vacancies.length, added, errors });
    return { vacancies, errors };
  } finally {
    if (launched) await launched.then((started) => started.close(), () => undefined);
  }
}
