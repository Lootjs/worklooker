import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { detectCandidateSource, evaluateCandidateVerdict, normalizeProbeInput, upsertCandidateRow } from "./source-probe.js";
import { sources } from "./sources.js";

describe("source-probe", () => {
  it("normalizes @handles and t.me links to public web previews", () => {
    assert.equal(normalizeProbeInput("@remote_jobs").href, "https://t.me/s/remote_jobs");
    assert.equal(normalizeProbeInput("https://t.me/remote_jobs").href, "https://t.me/s/remote_jobs");
  });

  it("uses the registered Telegram collector settings when probing a configured channel", () => {
    const candidate = detectCandidateSource("@javascript_jobs_feed");
    assert.equal(candidate.source, sources.find((source) => source.id === "javascript-jobs-feed"));
    assert.equal(candidate.source.telegramVacancyLinks, true);
  });

  it("detects direct ATS URLs and embedded career-page widgets", () => {
    assert.equal(detectCandidateSource("https://jobs.lever.co/spotify").source.format, "lever");
    assert.equal(detectCandidateSource("https://tabby.pinpointhq.com").source.format, "pinpoint");
    assert.equal(detectCandidateSource("https://apply.workable.com/rydoo").source.format, "workable");
    assert.equal(detectCandidateSource("https://jobs.smartrecruiters.com/Wise").source.format, "smartrecruiters");

    const embedded = detectCandidateSource("https://acme.example/careers", `<iframe src="https://jobs.ashbyhq.com/acme-ai"></iframe>`);
    assert.equal(embedded.source.format, "ashby");
    assert.equal(embedded.canonicalUrl, "https://acme.example/careers");

    const jsonLd = detectCandidateSource("https://acme.example/jobs", `<script type="application/ld+json">{"@type":"JobPosting"}</script>`);
    assert.equal(jsonLd.source.format, "json-ld");
  });

  it("assigns verdicts from probe reports", () => {
    const candidate = detectCandidateSource("https://jobs.lever.co/new-startup");
    assert.equal(
      evaluateCandidateVerdict(candidate, { sourceId: "new-startup", collectedAt: "2026-11-30T00:00:00Z", found: 20, matched: 2, added: 2, dropped: {} }).verdict,
      "подходит",
    );
    assert.equal(
      evaluateCandidateVerdict(candidate, { sourceId: "new-startup", collectedAt: "2026-11-30T00:00:00Z", found: 200, matched: 1, added: 1, dropped: {} }).verdict,
      "мало подходящих",
    );
    assert.equal(
      evaluateCandidateVerdict(candidate, { sourceId: "new-startup", collectedAt: "2026-11-30T00:00:00Z", found: 0, matched: 0, added: 0, error: "сайт вернул HTTP 403", dropped: {} }).verdict,
      "требует входа",
    );
  });

  it("updates existing rows in place and appends new rows to the markdown table", () => {
    const initial = [
      "| Кандидат | Тип | Адрес | Проверен | Вердикт | Причина |",
      "|---|---|---|---|---|---|",
      "| Acme | площадка | https://jobs.lever.co/acme | 2026-10-01 | не проверен | черновик |",
    ].join("\n");

    const updated = upsertCandidateRow(initial, {
      name: "Acme",
      kind: "площадка",
      url: "https://jobs.lever.co/acme/",
      checkedOn: "2026-11-30",
      verdict: "подходит",
      reason: "Lever API: 10 вакансий, прошло 2 (20%)",
    });
    assert.equal(updated.match(/jobs\.lever\.co\/acme/g)?.length, 1);
    assert.match(updated, /\| 2026-11-30 \| подходит \|/);

    const appended = upsertCandidateRow(updated, {
      name: "@new_jobs",
      kind: "канал",
      url: "https://t.me/s/new_jobs",
      checkedOn: "2026-11-30",
      verdict: "нет свежих подходящих",
      reason: "Telegram web preview: 20 вакансий, прошло 0 (0%)",
    });
    assert.match(appended, /\| @new_jobs \| канал \| https:\/\/t\.me\/s\/new_jobs \|/);
  });
});
