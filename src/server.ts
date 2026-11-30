import express from "express";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { stat } from "node:fs/promises";
import type { CollectionStatus, ProfileSaveResult, ProfileState, SourceSummary } from "./api.js";
import { dataPath, isCollectionRunning } from "./data-files.js";
import { readLocalConfig, readProfile, saveProfile, setSourceDisabled } from "./local-config.js";
import { readSourceReports } from "./source-reports.js";
import { activeSourceIds, allSources } from "./sources.js";
import { isExpiredPost, pruneInactiveSources, readVacancies, rerateQueuedVacancies, setVacancyStatus, sortQueue, type SavedVacancy, type VacancyStatus } from "./store.js";

const app = express();
app.use(express.json());

/** Stored vacancies without queued posts that have aged out, ordered for the queue. */
async function visibleVacancies(): Promise<SavedVacancy[]> {
  const { maxAgeDays } = readProfile().profile;
  return sortQueue((await readVacancies()).filter((vacancy) => !isExpiredPost(vacancy, maxAgeDays)));
}

app.get("/api/vacancies", async (request, response) => {
  const status = request.query.status;
  const vacancies = await visibleVacancies();
  response.json(status ? vacancies.filter((vacancy) => vacancy.status === status) : vacancies);
});

app.post("/api/vacancies/:id/status", async (request, response) => {
  const status = request.body?.status as VacancyStatus;
  if (!(["new", "liked", "rejected"] as string[]).includes(status)) return response.status(400).json({ error: "Unknown status" });
  const vacancy = await setVacancyStatus(request.params.id, status);
  return vacancy ? response.json(vacancy) : response.status(404).json({ error: "Vacancy not found" });
});

/** Every configured source with its last collection report and the user's decisions on it. */
app.get("/api/sources", async (_request, response) => {
  const [reports, vacancies] = await Promise.all([readSourceReports(), visibleVacancies()]);
  const disabled = new Set(readLocalConfig().disabledSources ?? []);
  response.json(allSources.map((source): SourceSummary => {
    const own = vacancies.filter((vacancy) => vacancy.source === source.id);
    const count = (status: VacancyStatus) => own.filter((vacancy) => vacancy.status === status).length;
    return {
      id: source.id,
      name: source.name,
      url: source.url,
      enabled: !disabled.has(source.id),
      report: reports[source.id],
      queued: count("new"),
      liked: count("liked"),
      rejected: count("rejected"),
    };
  }));
});

app.post("/api/sources/:id/enabled", async (request, response) => {
  const enabled = request.body?.enabled;
  if (typeof enabled !== "boolean") return response.status(400).json({ error: "enabled must be true or false" });
  if (!allSources.some((source) => source.id === request.params.id)) return response.status(404).json({ error: "Source not found" });
  setSourceDisabled(request.params.id, !enabled);
  // A switched-off source's undecided cards leave the queue now; they return with its next collection.
  if (!enabled) await pruneInactiveSources(activeSourceIds());
  return response.json({ id: request.params.id, enabled });
});

app.get("/api/profile", (_request, response) => {
  const state: ProfileState = readProfile();
  response.json(state);
});

app.post("/api/profile", async (request, response) => {
  try {
    const profile = saveProfile(request.body?.profile);
    const { kept, dropped } = await rerateQueuedVacancies(profile);
    const result: ProfileSaveResult = { profile, isExample: false, kept, dropped };
    return response.json(result);
  } catch (error: unknown) {
    return response.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

/** Changes whenever a collection, from any process, writes vacancies or reports. */
async function dataVersion(): Promise<string> {
  const mtime = (name: string) => stat(dataPath(name)).then((info) => info.mtimeMs, () => 0);
  return (await Promise.all([mtime("vacancies.json"), mtime("sources.json")])).join("-");
}

/**
 * Collections run outside the server (the scheduler in batches, or
 * `pnpm collect` by hand), so the interface asks here whether one is running
 * and whether the data changed since it last looked.
 */
app.get("/api/status", async (_request, response) => {
  const [collecting, version, reports] = await Promise.all([isCollectionRunning(), dataVersion(), readSourceReports()]);
  const times = Object.values(reports).map((report) => report.collectedAt).sort();
  const status: CollectionStatus = { collecting, version, lastCollectedAt: times.at(-1) };
  response.json(status);
});

const webRoot = resolve("dist/web");
if (existsSync(webRoot)) app.use(express.static(webRoot));
app.get("/{*path}", (_request, response) => existsSync(webRoot) ? response.sendFile(resolve(webRoot, "index.html")) : response.status(404).send("Build the web app with pnpm build or use pnpm dev."));

const port = Number(process.env.PORT) || 8787;
app.listen(port, () => console.log(`Worklooker API: http://localhost:${port}`));
