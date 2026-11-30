import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { RatedVacancy } from "./types.js";

// The store reads its folder when first imported: point it at a scratch one.
const directory = await mkdtemp(join(tmpdir(), "worklooker-store-"));
process.env.WORKLOOKER_DATA_DIR = directory;
const { mergeSourceVacancies, pruneInactiveSources, readVacancies, rerateQueuedVacancies, setVacancyStatus, sortQueue, vacancyId } = await import("./store.js");
const { CollectionBusyError, isCollectionRunning, serializedWith, withCollectionLock } = await import("./data-files.js");
type Saved = Awaited<ReturnType<typeof readVacancies>>[number];

after(() => rm(directory, { recursive: true, force: true }));

function rated(title: string, extra: Partial<RatedVacancy> = {}): RatedVacancy {
  return { source: "board", sourceName: "Board", title, url: `https://example.com/${encodeURIComponent(title)}`, snippet: "", remoteByDefault: true, fetchedAt: "2026-11-20T00:00:00.000Z", score: 11, reasons: [], ...extra };
}

function saved(title: string, status: Saved["status"], extra: Partial<RatedVacancy> = {}): Saved {
  const vacancy = rated(title, extra);
  return { ...vacancy, id: vacancyId(vacancy), status };
}

async function store(vacancies: Saved[]): Promise<void> {
  await writeFile(join(directory, "vacancies.json"), JSON.stringify(vacancies));
}

describe("store", () => {
  beforeEach(() => store([]));

  it("keeps a liked vacancy that looks like a digest", async () => {
    await store([saved("Вакансии за неделю: Tech Lead", "liked")]);
    await mergeSourceVacancies("other", []);
    assert.equal((await readVacancies()).length, 1);
  });

  it("drops an undecided digest", async () => {
    await store([saved("Вакансии за неделю", "new")]);
    await mergeSourceVacancies("other", []);
    assert.equal((await readVacancies()).length, 0);
  });

  it("treats legal forms as the same company", async () => {
    await store([saved("Tech Lead", "rejected", { company: "Acme Inc." })]);
    const { added } = await mergeSourceVacancies("board", [rated("Tech Lead", { company: "ACME" })]);
    assert.equal(added, 0);
    assert.deepEqual((await readVacancies()).map((vacancy) => vacancy.status), ["rejected"]);
  });

  it("does not queue a post already stored from another channel", async () => {
    const title = "Senior Frontend Engineer в Mad Devs";
    await store([saved(title, "rejected", { source: "channel-a" })]);
    const { added } = await mergeSourceVacancies("channel-b", [rated(title, { source: "channel-b" })]);
    assert.equal(added, 0);
  });

  it("keeps short titles from different channels apart", async () => {
    await store([saved("Tech Lead", "rejected", { source: "channel-a" })]);
    const { added } = await mergeSourceVacancies("channel-b", [rated("Tech Lead", { source: "channel-b" })]);
    assert.equal(added, 1);
  });

  it("keeps the first collection date when the source gives none", async () => {
    await mergeSourceVacancies("board", [rated("Tech Lead", { fetchedAt: "2026-11-01T00:00:00.000Z" })]);
    await mergeSourceVacancies("board", [rated("Tech Lead", { fetchedAt: "2026-11-20T00:00:00.000Z" })]);
    const [vacancy] = await readVacancies();
    assert.equal(vacancy.publishedAt, "2026-11-01T00:00:00.000Z");
    assert.equal(vacancy.publishedAtSource, "collector");
  });

  it("prefers the source's own date", async () => {
    await mergeSourceVacancies("board", [rated("Tech Lead")]);
    await mergeSourceVacancies("board", [rated("Tech Lead", { publishedAt: "2026-10-01T00:00:00.000Z", publishedAtSource: "source" })]);
    const [vacancy] = await readVacancies();
    assert.equal(vacancy.publishedAtSource, "source");
  });

  it("merges copies that turn out to be one vacancy, keeping the like", async () => {
    // An earlier version kept "Acme Inc." and "Acme" apart; the copy was rejected after the like.
    await store([
      { ...saved("Tech Lead", "liked", { company: "Acme Inc." }), id: "old-1" },
      { ...saved("Tech Lead", "rejected", { company: "Acme" }), id: "old-2" },
    ]);
    assert.deepEqual((await readVacancies()).map((vacancy) => vacancy.status), ["liked"]);
  });

  it("prunes undecided cards of inactive sources only", async () => {
    await store([saved("Tech Lead", "new", { source: "off" }), saved("Head of Frontend", "liked", { source: "off" }), saved("CTO", "new", { source: "on" })]);
    await pruneInactiveSources(new Set(["on"]));
    assert.deepEqual((await readVacancies()).map((vacancy) => vacancy.title).sort(), ["CTO", "Head of Frontend"]);
  });

  it("keeps a decision made while a collection writes", async () => {
    await store([saved("Tech Lead", "new")]);
    const [vacancy] = await readVacancies();
    await Promise.all([setVacancyStatus(vacancy.id, "liked"), mergeSourceVacancies("board", [rated("Tech Lead"), rated("CTO")])]);
    assert.equal((await readVacancies()).find((item) => item.title === "Tech Lead")?.status, "liked");
  });

  it("orders queued cards by fit tier, then newest publication date", () => {
    const ordered = sortQueue([
      saved("Review Fresh", "new", { score: 7, publishedAt: "2026-11-29T00:00:00.000Z" }),
      saved("Strong Older", "new", { score: 14, publishedAt: "2026-11-10T00:00:00.000Z" }),
      saved("Good Fresh", "new", { score: 9, publishedAt: "2026-11-28T00:00:00.000Z" }),
      saved("Strong Fresh", "new", { score: 12, publishedAt: "2026-11-27T00:00:00.000Z" }),
    ]);
    assert.deepEqual(ordered.map((item) => item.title), ["Strong Fresh", "Strong Older", "Good Fresh", "Review Fresh"]);
  });

  it("marks a liked vacancy closed when absent from openUrls, and clears it if reopened", async () => {
    const liked = saved("Tech Lead", "liked", { url: "https://example.com/1" });
    await store([liked]);
    await mergeSourceVacancies("board", [], { openUrls: new Set(["https://example.com/2"]), now: "2026-11-25T12:00:00.000Z" });
    assert.equal((await readVacancies())[0]?.closedAt, "2026-11-25T12:00:00.000Z");

    // Still open on the board, even if a stricter profile filtered it out of `incoming`.
    await mergeSourceVacancies("board", [], { openUrls: new Set(["https://example.com/1"]) });
    assert.equal((await readVacancies())[0]?.closedAt, undefined);
  });

  it("preserves past rejection when a company-less record later gains a company", async () => {
    await store([saved("Staff Frontend Engineer", "rejected", { source: "builtin-frontend", url: "https://builtin.com/job/staff-frontend-engineer/9351521" })]);
    const { added } = await mergeSourceVacancies("builtin-frontend", [
      rated("Staff Frontend Engineer", { source: "builtin-frontend", company: "PrizePicks", url: "https://builtin.com/job/staff-frontend-engineer/9351521" }),
    ]);
    assert.equal(added, 0);
    const all = await readVacancies();
    assert.equal(all.length, 1);
    assert.equal(all[0]?.status, "rejected");
    assert.equal(all[0]?.company, "PrizePicks");
  });

  it("re-rates queued cards on profile save while keeping liked and rejected decisions", async () => {
    await store([
      saved("Frontend Lead", "new", { snippet: "Remote TypeScript role", score: 11 }),
      saved("Backend Developer", "new", { snippet: "Remote Go role", score: 7 }),
      saved("Backend Developer", "liked", { company: "SavedCo", snippet: "Remote Go role", score: 7 }),
    ]);
    const result = await rerateQueuedVacancies({
      roles: ["frontend lead"],
      field: ["frontend"],
      seniority: ["senior"],
      skills: ["TypeScript"],
      remoteOnly: true,
      preferRussian: false,
      minScore: 6,
    });
    assert.deepEqual(result, { kept: 1, dropped: 1 });
    const remaining = await readVacancies();
    assert.deepEqual(remaining.map((item) => `${item.title}:${item.status}`), ["Frontend Lead:new", "Backend Developer:liked"]);
    assert.equal(remaining[0]?.score, 12);
  });
});

it("file lock keeps two writers from losing each other's changes", async () => {
  // Two queues stand for two processes: only the file lock orders them.
  const counter = join(directory, "counter.txt");
  await writeFile(counter, "0");
  const increment = async () => {
    const value = Number(await readFile(counter, "utf8"));
    await new Promise((resolve) => setTimeout(resolve, 5));
    await writeFile(counter, String(value + 1));
  };
  const first = serializedWith("counter");
  const second = serializedWith("counter");
  await Promise.all(Array.from({ length: 10 }, (_, index) => (index % 2 ? first : second)(increment)));
  assert.equal(await readFile(counter, "utf8"), "10");
});

it("collection lock turns a second collection away instead of queueing it", async () => {
  let second: unknown;
  await withCollectionLock(async () => {
    assert.equal(await isCollectionRunning(), true);
    second = await withCollectionLock(async () => "ran").catch((error: unknown) => error);
  });
  assert.ok(second instanceof CollectionBusyError);
  assert.equal(await isCollectionRunning(), false);
});

it("collection lock of a dead process expires", async () => {
  const lock = join(directory, "collect.lock");
  await writeFile(lock, "12345");
  const longAgo = new Date(Date.now() - 10 * 60_000);
  await utimes(lock, longAgo, longAgo);
  assert.equal(await isCollectionRunning(), false);
  assert.equal(await withCollectionLock(async () => "ran"), "ran");
});
