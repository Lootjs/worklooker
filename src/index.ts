import { mkdir, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { collectVacancies } from "./collect.js";
import { CollectionBusyError, dataDirectory, dataPath, withCollectionLock } from "./data-files.js";
import { readProfile } from "./local-config.js";

/** `pnpm collect` reads every stale source; `pnpm collect --batch 5` only the five left alone the longest. */
function batchSize(): number | undefined {
  const { batch } = parseArgs({ options: { batch: { type: "string" } } }).values;
  if (batch === undefined) return undefined;
  const size = Number(batch);
  if (!Number.isInteger(size) || size < 1) throw new Error(`--batch ждёт целое число больше нуля, получено «${batch}»`);
  return size;
}

async function main(): Promise<void> {
  const batch = batchSize();
  let total = 0;
  // Each source is saved to data/vacancies.json as soon as it finishes.
  const { vacancies: rated, errors } = await withCollectionLock(() => collectVacancies((event) => {
    if (event.type === "start") {
      total = event.total;
      // One line for every skipped source, not one per source.
      if (event.fresh) console.log(`Пропущено источников, собранных недавно: ${event.fresh}.`);
      if (event.waiting) console.log(`Ждут следующей порции: ${event.waiting}.`);
    }
    if (event.type === "source") console.log(`[${event.done}/${event.total}] ${event.sourceName}: ${event.error ? `ошибка — ${event.error}` : `подходящих ${event.matched}, новых ${event.added}`}`);
  }, { batch }));
  // Nothing was read: keep the last report instead of replacing it with an empty one.
  if (!total) return;

  await mkdir(dataDirectory, { recursive: true });
  const generatedAt = new Date().toISOString();
  const failures = errors.map((error) => `${error.sourceName}: ${error.message}`);
  await writeFile(dataPath("latest.json"), JSON.stringify({ generatedAt, profile: readProfile().profile, vacancies: rated, errors }, null, 2));
  const lines = [
    "# Подходящие вакансии",
    "",
    `Обновлено: ${generatedAt}`,
    "",
    ...rated.flatMap((vacancy) => [
      `## ${vacancy.title}${vacancy.company ? ` — ${vacancy.company}` : ""}`,
      `**${vacancy.sourceName} · ${vacancy.score}/?** — ${vacancy.reasons.join("; ")}`,
      vacancy.snippet,
      vacancy.url,
      "",
    ]),
    ...(failures.length ? ["## Недоступные источники", "", ...failures.map((failure) => `- ${failure}`), ""] : []),
  ];
  await writeFile(dataPath("latest.md"), lines.join("\n"));
  console.log(`Найдено подходящих вакансий: ${rated.length}. Результат: ${dataPath("latest.md")}`);
  if (failures.length) console.warn(`Ошибки источников: ${failures.join(" | ")}`);
}

main().catch((error: unknown) => {
  if (error instanceof CollectionBusyError) return console.log(`${error.message}: этот запуск пропущен.`);
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
