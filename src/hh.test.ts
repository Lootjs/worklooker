import assert from "node:assert/strict";
import { it } from "node:test";
import { hhQuery, hhSearchUrl, hhVacancy, parseHhSearchPage } from "./hh.js";
import { sources } from "./sources.js";

const source = sources.find(({ id }) => id === "hh")!;

/** A result page as hh serves it: the state is HTML-escaped JSON inside a template. */
function page(state: object): string {
  const escaped = JSON.stringify(state).replace(/&/g, "&amp;").replace(/"/g, "&#34;").replace(/</g, "&lt;");
  return `<html><body><template id="HH-Lux-InitialState">${escaped}</template></body></html>`;
}

it("asks hh for a profile role in the title and the field anywhere", () => {
  assert.equal(hhQuery(["tech lead", "техлид*", "Tech  Lead", "cto"], ["vue", "front-end"]), "NAME:(\"tech lead\" OR техлид* OR \"Tech Lead\" OR cto) AND (vue OR front-end)");
  assert.equal(hhQuery(["cto"], []), "NAME:(cto)");
  const url = new URL(hhSearchUrl(source, "NAME:(cto)", 2));
  assert.equal(url.searchParams.get("text"), "NAME:(cto)");
  assert.equal(url.searchParams.get("work_format"), "REMOTE");
  assert.equal(url.searchParams.get("page"), "2");
});

it("reads vacancies from the embedded search state", () => {
  const html = page({
    vacancySearchResult: {
      vacancies: [{
        vacancyId: 123,
        name: "Руководитель frontend-разработки",
        company: { name: "ООО Пример", visibleName: "Пример & Ко" },
        area: { name: "Алматы" },
        publicationTime: { $: "2026-11-24T16:20:47.253+03:00" },
        compensation: { from: 3000, to: 4000, currencyCode: "USD", gross: false },
        workFormats: [{ workFormatsElement: ["REMOTE", "HYBRID"] }],
        snippet: { req: "Vue 3 и <highlighttext>TypeScript</highlighttext>", resp: "Вести команду", cond: null },
      }],
      paging: { pages: [{ page: 0 }, { page: 1 }, { page: 3 }] },
    },
  });
  const { vacancies, lastPage } = parseHhSearchPage(html);
  assert.equal(lastPage, 3);
  const vacancy = hhVacancy(source, vacancies[0])!;
  assert.equal(vacancy.url, "https://hh.kz/vacancy/123");
  assert.equal(vacancy.company, "Пример & Ко");
  assert.equal(vacancy.remote, true);
  assert.equal(vacancy.publishedAt, "2026-11-24T13:20:47.253Z");
  assert.match(vacancy.snippet, /Регион на hh: Алматы · Формат: удалённо, гибрид · 3\s000–4\s000 USD на руки/);
  assert.match(vacancy.snippet, /Требования: Vue 3 и TypeScript\n\nОбязанности: Вести команду$/);
});

it("fails loudly on a page without search state", () => {
  assert.throws(() => parseHhSearchPage("<html>captcha</html>"), /капча/);
});
