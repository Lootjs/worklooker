import assert from "node:assert/strict";
import { it } from "node:test";
import { extractCompanyFromText, formatVacancyText } from "./scrape.js";
import { digestPattern } from "./text.js";

it("removes only the opening title from the description", () => {
  const post = "#vacancy Frontend Lead в Acme 📍Remote\nМы ищем Frontend Lead в Acme, который возглавит команду.";
  const { title, company, snippet } = formatVacancyText(post, "Channel");
  assert.equal(title, "Frontend Lead в Acme");
  assert.equal(company, "Acme");
  assert.match(snippet, /Мы ищем Frontend Lead в Acme, который/);
});

it("extracts explicit companies from Telegram post formats without matching roles or locations", () => {
  assert.equal(extractCompanyFromText("💼 Backend разработчик / CTO 🏢 OperAI 🎯 Сеньор"), "OperAI");
  assert.equal(extractCompanyFromText("Вакансия: Head of Sales", "Компания: dTelecom; Локация: весь мир"), "dTelecom");
  assert.equal(extractCompanyFromText("Engineering Manager / Karta.io ✅"), "Karta.io");
  assert.equal(extractCompanyFromText("Frontend Developer (Vue 3, TypeScript) в Kleos (ex. Stape)"), "Kleos (ex. Stape)");
  assert.equal(extractCompanyFromText("Senior Java Developer / Tech Lead"), undefined);
  assert.equal(extractCompanyFromText("Tech Lead в команду платформы"), undefined);
  assert.equal(extractCompanyFromText("Senior Frontend Developer в РФ"), undefined);
});

it("takes the author out of the title", () => {
  const { title, author } = formatVacancyText("Алла Клименко Senior Frontend Engineer в Mad Devs 📍Remote", "Channel");
  assert.equal(author, "Алла Клименко");
  assert.equal(title, "Senior Frontend Engineer в Mad Devs");
});

it("recognises digests in Russian and English", () => {
  assert.ok(digestPattern.test("Подборка вакансий за неделю"));
  assert.ok(digestPattern.test("Свежие роли #дайджест"));
  assert.ok(!digestPattern.test("Вакансия: Tech Lead#digestive"));
});
