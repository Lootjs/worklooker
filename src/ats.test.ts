import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseGetmatchOffersPage } from "./getmatch.js";
import { parseLeverPostings } from "./lever.js";
import { parsePinpointPostings } from "./pinpoint.js";
import { formatSmartRecruitersDetail, parseSmartRecruitersListing } from "./smartrecruiters.js";
import { leverSource, pinpointSource, smartRecruitersSource, workableSource } from "./sources.js";
import { formatWorkableDetail, parseWorkableListing } from "./workable.js";

describe("ATS adapters", () => {
  it("parses Pinpoint postings, merges locations and marks remote status", () => {
    const source = pinpointSource("tabby", "Tabby careers", "tabby", "Tabby");
    const vacancies = parsePinpointPostings(source, JSON.stringify({
      data: [
        {
          id: "1",
          title: "Engineering Manager",
          url: "https://tabby.pinpointhq.com/en/postings/71c10dc9-c190-491a-8079-a23c3478e652",
          workplace_type: "remote",
          compensation: "$120k–$150k",
          compensation_visible: true,
          description: "<p>Lead our payments platform.</p>",
          key_responsibilities_header: "Responsibilities",
          key_responsibilities: "<ul><li>Guide teams</li></ul>",
          published_at: "2026-11-20T10:00:00Z",
          location: { name: "Remote", city: "Belgrade" },
        },
        {
          id: "2",
          title: "Engineering Manager",
          url: "https://tabby.pinpointhq.com/en/postings/88888888-c190-491a-8079-a23c3478e652",
          workplace_type: "onsite",
          location: { name: "Office", city: "Dubai" },
        },
      ],
    }));
    assert.equal(vacancies.length, 1);
    assert.equal(vacancies[0]?.company, "Tabby");
    assert.equal(vacancies[0]?.remote, true);
    assert.match(vacancies[0]!.snippet, /Remote · Remote, Belgrade; Office, Dubai · \$120k–\$150k/);
    assert.match(vacancies[0]!.snippet, /Lead our payments platform\./);
  });

  it("parses Lever postings with lists and workplaceType", () => {
    const source = leverSource("spotify", "Spotify", "spotify");
    const vacancies = parseLeverPostings(source, JSON.stringify([
      {
        text: "Senior Engineering Manager",
        hostedUrl: "https://jobs.lever.co/spotify/2a55d6c9-c564-443a-be3e-a3851db5a93b",
        createdAt: 1764000000000,
        workplaceType: "remote",
        description: "<p>Lead web engineering.</p>",
        lists: [{ text: "What you'll do", content: "<li>Coach engineers</li>" }],
        categories: { allLocations: ["Stockholm", "Remote EMEA"], department: "Engineering" },
      },
    ]));
    assert.equal(vacancies.length, 1);
    assert.equal(vacancies[0]?.company, "Spotify");
    assert.equal(vacancies[0]?.remote, true);
    assert.match(vacancies[0]!.snippet, /Remote · Stockholm; Remote EMEA · Engineering/);
    assert.match(vacancies[0]!.snippet, /What you'll do\n• Coach engineers/);
  });

  it("parses Workable v3 listings and v2 detail sections", () => {
    const source = workableSource("rydoo", "Rydoo", "rydoo");
    const entries = parseWorkableListing(source, "rydoo", [JSON.stringify({
      results: [
        {
          title: "Technical Lead",
          shortcode: "F8DE96CFD7",
          remote: true,
          workplace: "remote",
          published: "2026-11-15T00:00:00.000Z",
          department: ["Product"],
          locations: [{ city: "Lisbon", country: "Portugal" }],
        },
      ],
    })]);
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.vacancy.company, "Rydoo");
    assert.equal(entries[0]?.vacancy.remote, true);
    assert.match(entries[0]!.vacancy.snippet, /Remote · Lisbon, Portugal · Product/);
    const detail = formatWorkableDetail({
      description: "<p>Build TypeScript & Vue apps.</p>",
      requirements: "<ul><li>5+ years</li></ul>",
    });
    assert.match(detail, /Build TypeScript & Vue apps\./);
    assert.match(detail, /Requirements\n• 5\+ years/);
  });

  it("parses SmartRecruiters listings and detail sections", () => {
    const source = smartRecruitersSource("wise", "Wise", "Wise");
    const entries = parseSmartRecruitersListing(source, [JSON.stringify({
      content: [
        {
          id: "744000164215028",
          name: "Frontend Tech Lead",
          releasedDate: "2026-11-28T01:41:08.804Z",
          company: { identifier: "Wise", name: "Wise" },
          location: { city: "Tallinn", country: "ee", remote: true, hybrid: false, fullLocation: "Tallinn, , Estonia" },
          department: { label: "Engineering" },
        },
      ],
    })]);
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.vacancy.remote, true);
    assert.equal(entries[0]?.vacancy.company, "Wise");
    const detailText = formatSmartRecruitersDetail({
      jobAd: {
        sections: {
          jobDescription: { title: "Job Description", text: "<p>Own web platform.</p>" },
          qualifications: { title: "Qualifications", text: "<ul><li>TypeScript</li></ul>" },
        },
      },
    });
    assert.match(detailText, /Job Description\nOwn web platform\./);
    assert.match(detailText, /Qualifications\n• TypeScript/);
  });

  it("parses Getmatch JSON offers, marks Russia-only remote, and hides incognito companies", () => {
    const source = {
      id: "getmatch",
      name: "Getmatch",
      url: "https://getmatch.ru/vacancies?l=remote",
      format: "getmatch" as const,
      remoteByDefault: true,
      vacancyPathPatterns: [/^\/vacancies\/\d+/],
    };
    const { vacancies } = parseGetmatchOffersPage(source, JSON.stringify({
      meta: { total: 2 },
      offers: [
        {
          id: 35973,
          position: "Tech Lead Frontend",
          url: "/vacancies/35973-tech-lead-frontend?s=offers",
          published_at: "2026-11-29T09:01:19.241891",
          company: { name: "X5 Tech" },
          offer_description: "<b>Что делать:</b> Вести команду.",
          skills_objects: [{ name: "TypeScript" }, { name: "Vue" }],
          location_requirements: [{ location_id: "moscow__mo__russia", format: "remote", country: "Россия", ancestors: ["russia"] }],
          location_items: [{ label: "Москва", format: "remote" }],
        },
        {
          id: 36000,
          position: "Engineering Manager",
          url: "/vacancies/36000-engineering-manager",
          incognito_publication: true,
          company: { name: "Hidden" },
          offer_description: "Global product team.",
          location_requirements: [{ location_id: "_cu-world", format: "remote", city: "Весь мир" }],
          location_items: [{ label: "Весь мир", format: "remote" }],
        },
      ],
    }));
    assert.equal(vacancies.length, 2);
    assert.equal(vacancies[0]?.company, "X5 Tech");
    assert.equal(vacancies[0]?.url, "https://getmatch.ru/vacancies/35973-tech-lead-frontend");
    assert.match(vacancies[0]!.snippet, /Удалённо по России · Москва · Стек: TypeScript, Vue/);
    assert.equal(vacancies[1]?.company, undefined);
    assert.match(vacancies[1]!.snippet, /Удалённо · Весь мир/);
  });
});
