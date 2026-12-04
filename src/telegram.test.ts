import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { telegramGroupSources } from "./sources.js";
import { formatTelegramDigest, groupMessageVacancy } from "./telegram.js";
import type { RatedVacancy } from "./types.js";
import { isVacancyUrl } from "./vacancy.js";

function vacancy(title: string, score: number, extra: Partial<RatedVacancy> = {}): RatedVacancy {
  return {
    source: "ashby",
    sourceName: "ElevenLabs",
    company: "ElevenLabs",
    title,
    url: `https://jobs.ashbyhq.com/elevenlabs/${encodeURIComponent(title)}`,
    snippet: "",
    remoteByDefault: false,
    fetchedAt: "2026-11-30T00:00:00.000Z",
    publishedAt: "2026-11-30T00:00:00.000Z",
    publishedAtSource: "source",
    score,
    reasons: ["удалённый формат", "целевая роль"],
    ...extra,
  };
}

describe("formatTelegramDigest", () => {
  it("skips review-tier vacancies below score 9", () => {
    assert.deepEqual(formatTelegramDigest([vacancy("Senior Frontend", 8)]), []);
  });

  it("formats strong before good and escapes HTML characters", () => {
    const chunks = formatTelegramDigest([
      vacancy("Good Role <TS>", 10, { publishedAt: "2026-11-30T00:00:00.000Z" }),
      vacancy("Strong Role & Lead", 13, { publishedAt: "2026-11-25T00:00:00.000Z" }),
    ]);
    assert.equal(chunks.length, 1);
    assert.match(chunks[0]!, /Strong Role &amp; Lead — ElevenLabs[\s\S]*Good Role &lt;TS&gt; — ElevenLabs/);
    assert.match(chunks[0]!, /Сильное соответствие/);
    assert.match(chunks[0]!, /Хорошее соответствие/);
  });

  it("splits large batches below Telegram's 4096-character limit", () => {
    const many = Array.from({ length: 30 }, (_, index) => vacancy(`Engineering Manager #${index + 1} with a long descriptive team title`, 12));
    const chunks = formatTelegramDigest(many);
    assert.ok(chunks.length > 1);
    assert.ok(chunks.every((chunk) => chunk.length <= 3_800));
  });
});

describe("groupMessageVacancy", () => {
  const group = telegramGroupSources.find((source) => source.id === "jobs-it")!;

  it("turns a vacancy post into a vacancy linking to the message", () => {
    const vacancy = groupMessageVacancy(group, "jobs_it", {
      id: 4242,
      date: Date.parse("2026-12-04T10:00:00Z") / 1_000,
      message: "#вакансия #remote #frontend\nTech Lead Frontend в Acme\nУдалённо, Vue 3, TypeScript",
    });
    assert.equal(vacancy?.url, "https://t.me/jobs_it/4242");
    assert.ok(isVacancyUrl(group, vacancy!.url));
    assert.equal(vacancy?.publishedAt, "2026-12-04T10:00:00.000Z");
    assert.match(vacancy!.title, /^Tech Lead Frontend/);
  });

  it("skips résumés and empty posts", () => {
    assert.equal(groupMessageVacancy(group, "jobs_it", { id: 1, message: "#резюме #frontend\nSenior Frontend, ищу удалёнку" }), undefined);
    assert.equal(groupMessageVacancy(group, "jobs_it", { id: 2, message: "#resume #cv\nTeam Lead" }), undefined);
    assert.equal(groupMessageVacancy(group, "jobs_it", { id: 3, message: "Ищу работу фронтенд-лидом" }), undefined);
    assert.equal(groupMessageVacancy(group, "jobs_it", { id: 4 }), undefined);
  });
});
