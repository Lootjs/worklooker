/**
 * Shapes the local API sends to the browser. The web app imports these as
 * types only, so it keeps no copies that could drift from the server.
 */
import type { MatchProfile } from "./local-config.js";
import type { SourceReport } from "./source-reports.js";

export type { MatchProfile } from "./local-config.js";
export type { DropReason } from "./match.js";
export type { SourceDropReason, SourceReport } from "./source-reports.js";
export type { SavedVacancy, VacancyStatus } from "./store.js";

export interface ProfileState {
  profile: MatchProfile;
  isExample: boolean;
}

export interface ProfileSaveResult extends ProfileState {
  kept: number;
  dropped: number;
}

/** One source in the sources view: its last collection and the user's decisions on it. */
export interface SourceSummary {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  report?: SourceReport;
  queued: number;
  liked: number;
  rejected: number;
}

/** Whether a collection is running in any process, and a token that changes with the data. */
export interface CollectionStatus {
  collecting: boolean;
  /** Compare with the previous value: a change means new vacancies or reports. */
  version: string;
  /** The latest attempt at any source. */
  lastCollectedAt?: string;
}
