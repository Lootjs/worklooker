import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatNoFluffJobsDetail, noFluffJobsSearch, parseNoFluffJobsSearch } from "./nofluffjobs.js";
import { parseOneRemoteJobs } from "./oneremotejobs.js";
import { parseRemoteOk } from "./remoteok.js";
import { splitCompany } from "./rss.js";
import { sources } from "./sources.js";

const source = (id: string) => sources.find((item) => item.id === id)!;

describe("splitCompany", () => {
  it("reads the We Work Remotely shape", () => {
    assert.deepEqual(splitCompany("Acme: Senior Frontend Engineer"), { company: "Acme", title: "Senior Frontend Engineer" });
  });

  it("keeps the last \" at \" for RemoteFirstJobs titles", () => {
    assert.deepEqual(splitCompany("Head of Growth at Scale at Acme Inc.", "role at company"), { title: "Head of Growth at Scale", company: "Acme Inc." });
  });

  it("moves the DOU tail after the company to details", () => {
    assert.deepEqual(splitCompany("Lead Frontend Engineer (Vue.js) в United Tech, Київ, віддалено", "role в company"), {
      title: "Lead Frontend Engineer (Vue.js)",
      company: "United Tech",
      details: "Київ, віддалено",
    });
    assert.deepEqual(splitCompany("Frontend Developer", "role в company"), { title: "Frontend Developer" });
  });
});

describe("Remote OK", () => {
  it("skips the terms element and keeps the region in conditions", () => {
    const vacancies = parseRemoteOk(source("remoteok"), JSON.stringify([
      { last_updated: 1, legal: "API Terms of Service" },
      {
        id: "1138421",
        position: "Engineering Manager",
        company: "Warner Music Group",
        location: "US Only",
        tags: ["exec"],
        salary_min: 150000,
        salary_max: 180000,
        description: "<p>Lead the team.</p>",
        date: "2026-12-03T12:40:25+00:00",
        url: "https://remoteOK.com/remote-jobs/remote-engineering-manager-warner-music-group-1138421",
      },
    ]));
    assert.equal(vacancies.length, 1);
    assert.equal(vacancies[0]?.url, "https://remoteok.com/remote-jobs/remote-engineering-manager-warner-music-group-1138421");
    assert.equal(vacancies[0]?.remote, true);
    assert.match(vacancies[0]!.snippet, /^Remote · Region: US Only · USD 150000–180000 · exec\n\nLead the team\./);
  });
});

describe("No Fluff Jobs", () => {
  it("keeps the search criteria in the source address", () => {
    assert.equal(new URL(noFluffJobsSearch("remote tech lead")).searchParams.get("criteria"), "remote tech lead");
  });

  it("reads search postings and detail text", () => {
    const [entry] = parseNoFluffJobsSearch(source("nofluffjobs"), JSON.stringify({
      postings: [{
        id: "tech-lead-acme-Remote",
        url: "tech-lead-acme-remote",
        title: "Senior Frontend Vue Architect/Tech Lead",
        name: "Acme",
        seniority: ["Senior"],
        posted: Date.parse("2026-12-01T10:00:00Z"),
        location: { fullyRemote: true, places: [{ city: "Remote" }, { country: { name: "Poland" } }] },
        salary: { from: 20000, to: 25000, currency: "PLN", type: "b2b" },
      }],
    }));
    assert.equal(entry?.id, "tech-lead-acme-Remote");
    assert.equal(entry?.vacancy.url, "https://nofluffjobs.com/job/tech-lead-acme-remote");
    assert.equal(entry?.vacancy.remote, true);
    assert.equal(entry?.conditions, "Fully remote · Countries: Poland · Senior · 20000–25000 PLN (b2b)");
    assert.equal(
      formatNoFluffJobsDetail({ details: { description: "<p>Lead the web team.</p>" }, requirements: { musts: [{ value: "Vue" }, { value: "TypeScript" }] } }),
      "Lead the web team.\n\nMust have: Vue, TypeScript",
    );
  });
});

describe("OneRemoteJobs", () => {
  it("merges copies of one opening and drops tracking parameters", () => {
    const job = (id: number, location: string) => ({
      id,
      job_title: "Tech Lead (TypeScript)",
      company_name: "truelogic",
      apply_url: `https://jobs.ashbyhq.com/truelogic/${id}?utm_source=oneremotejobs.com&ref=oneremotejobs.com`,
      location,
      created_at: "2026-12-04T15:22:29.9+00:00",
    });
    const vacancies = parseOneRemoteJobs(source("oneremotejobs"), [
      JSON.stringify({ main: [], external: [job(1, "Remote - USA"), job(2, "Remote - Canada")] }),
      JSON.stringify({ main: [], external: [job(1, "Remote - USA")] }),
    ]);
    assert.equal(vacancies.length, 1);
    assert.equal(vacancies[0]?.url, "https://jobs.ashbyhq.com/truelogic/1");
    assert.equal(vacancies[0]?.snippet, "Location: Remote - USA; Remote - Canada");
  });
});
