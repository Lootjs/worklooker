import type { SavedVacancy } from "../../src/api";

export function formatDateTime(value: string): string {
  return new Intl.DateTimeFormat("ru-RU", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

/** Russian noun form for a count: 1 лайк, 3 лайка, 5 лайков. */
export function plural(count: number, one: string, few: string, many: string): string {
  const lastTwo = count % 100;
  const last = count % 10;
  return lastTwo >= 11 && lastTwo <= 14 ? many : last === 1 ? one : last >= 2 && last <= 4 ? few : many;
}

export function percent(share: number): string {
  return new Intl.NumberFormat("ru-RU", { style: "percent", maximumFractionDigits: share > 0 && share < 0.1 ? 1 : 0 }).format(share);
}

/** "<verb> сегодня", "<verb> вчера", "<verb> 3 дня назад". */
function daysAgo(verb: string, value: string): string {
  const days = Math.floor((Date.now() - new Date(value).getTime()) / 86_400_000);
  if (days <= 0) return `${verb} сегодня`;
  if (days === 1) return `${verb} вчера`;
  return `${verb} ${days} ${plural(days, "день", "дня", "дней")} назад`;
}

/** "опубликована 3 дня назад" when the source dates it, "найдена …" when only Worklooker does. */
export function ageLabel(vacancy: Pick<SavedVacancy, "publishedAt" | "publishedAtSource">): string | undefined {
  if (!vacancy.publishedAt) return undefined;
  return daysAgo(vacancy.publishedAtSource === "source" ? "опубликована" : "найдена", vacancy.publishedAt);
}

/** When the user liked it: "лайкнута 2 дня назад". */
export function likedLabel(vacancy: Pick<SavedVacancy, "decidedAt">): string | undefined {
  return vacancy.decidedAt ? daysAgo("лайкнута", vacancy.decidedAt) : undefined;
}

/** How long ago, short: "только что", "12 мин назад", "3 ч назад", "2 дня назад". */
export function formatAgo(value: string, now = Date.now()): string {
  const minutes = Math.floor((now - new Date(value).getTime()) / 60_000);
  if (minutes < 1) return "только что";
  if (minutes < 60) return `${minutes} мин назад`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ч назад`;
  const days = Math.floor(hours / 24);
  return `${days} ${plural(days, "день", "дня", "дней")} назад`;
}
