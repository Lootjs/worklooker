import { readFileSync, writeFileSync } from "node:fs";

/**
 * Who the vacancies are for. Phrases are case-insensitive; words may be
 * separated by any whitespace, and a trailing `*` lets a word continue, for
 * Russian endings: `руководител*` matches «руководитель», «руководителя».
 */
export interface MatchProfile {
  /** Target roles. Any of them in a vacancy's title is the strongest signal. */
  roles: string[];
  /**
   * Your field: a title in it ("Frontend Developer") at a senior level is kept
   * for manual review even without a target role.
   */
  field: string[];
  /** Seniority words; they also match as prefixes, e.g. `lead` matches «leadership». */
  seniority: string[];
  /** Skills shown as reasons and added to the score. */
  skills: string[];
  /** Drop every vacancy that is not remote: by the source's work format, or remote wording when it has none. */
  remoteOnly: boolean;
  /** Rank vacancies with a Russian-speaking environment higher. */
  preferRussian: boolean;
  /** Minimum score to enter the queue; 6 keeps remote senior roles in your field. */
  minScore: number;
  /** Roles you never take, matched in the title only: `junior`, `стажёр*`. */
  excludeRoles?: string[];
  /** Industries or companies you never take, matched anywhere in the text: `гемблинг*`. */
  blockers?: string[];
  /**
   * Drop vacancies that require working from Russia or come from a Russian
   * employer: "удалённо по РФ", "по ТК РФ", "аккредитованная IT-компания", «ООО».
   */
  excludeRussia?: boolean;
  /**
   * Drop vacancies that require working from the United States: "US only",
   * "Remote (US)", "must be based in the US", "authorized to work in the US".
   * An American employer alone does not count.
   */
  excludeUSA?: boolean;
  /**
   * Countries you can work from, in English as job boards write them:
   * `["Kazakhstan"]`. A vacancy whose source limits it to other countries is
   * dropped; one open to anywhere is kept. Empty: no country check.
   */
  workCountries?: string[];
  /**
   * Drop vacancies from feeds of posts (Telegram channels) published more than
   * this many days ago; 30 when absent. Career boards list only open vacancies
   * and are kept.
   */
  maxAgeDays?: number;
}

export const defaultMaxAgeDays = 30;

/** Machine-specific settings, kept out of Git. */
export interface LocalConfig {
  profile?: MatchProfile;
  /** Source ids from src/sources.ts which should not be collected. */
  disabledSources?: string[];
}

export const localConfigPath = "worklooker.local.json";
/** Committed template; also the fallback profile until a local one exists. */
export const exampleConfigPath = "worklooker.example.json";

function readJson(path: string): LocalConfig | undefined {
  let contents: string;
  try {
    contents = readFileSync(path, "utf8");
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    return JSON.parse(contents) as LocalConfig;
  } catch (error: unknown) {
    throw new Error(`${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function localConfigFile(): string {
  return process.env.WORKLOOKER_CONFIG_PATH ?? localConfigPath;
}

/** Read on every collection, so edits apply without restarting the server. */
export function readLocalConfig(): LocalConfig {
  return readJson(localConfigFile()) ?? {};
}

/**
 * Turns a source on or off in `disabledSources`. Only that field changes; the
 * rest of the file, including the profile, is written back as it was read.
 */
export function setSourceDisabled(id: string, disabled: boolean): string[] {
  const config = readLocalConfig();
  const others = (config.disabledSources ?? []).filter((item) => item !== id);
  const disabledSources = disabled ? [...others, id] : others;
  writeFileSync(localConfigFile(), `${JSON.stringify({ ...config, disabledSources }, null, 2)}\n`);
  return disabledSources;
}

function checkProfile(profile: MatchProfile, path: string): MatchProfile {
  const lists = ["roles", "field", "seniority", "skills"] as const;
  for (const key of lists) {
    if (!Array.isArray(profile[key]) || profile[key].some((item) => typeof item !== "string")) {
      throw new Error(`${path}: profile.${key} должен быть списком строк`);
    }
  }
  if (typeof profile.remoteOnly !== "boolean" || typeof profile.preferRussian !== "boolean") {
    throw new Error(`${path}: profile.remoteOnly и profile.preferRussian должны быть true или false`);
  }
  if (typeof profile.minScore !== "number") throw new Error(`${path}: profile.minScore должен быть числом`);
  for (const key of ["excludeRoles", "blockers", "workCountries"] as const) {
    const list = profile[key];
    if (list !== undefined && (!Array.isArray(list) || list.some((item) => typeof item !== "string"))) {
      throw new Error(`${path}: profile.${key} должен быть списком строк`);
    }
  }
  if (profile.maxAgeDays !== undefined && (typeof profile.maxAgeDays !== "number" || profile.maxAgeDays <= 0)) {
    throw new Error(`${path}: profile.maxAgeDays должен быть положительным числом`);
  }
  for (const key of ["excludeRussia", "excludeUSA"] as const) {
    if (profile[key] !== undefined && typeof profile[key] !== "boolean") throw new Error(`${path}: profile.${key} должен быть true или false`);
  }
  return { ...profile, maxAgeDays: profile.maxAgeDays ?? defaultMaxAgeDays };
}

export function validateProfile(profile: unknown, path = localConfigPath): MatchProfile {
  if (!profile || typeof profile !== "object") throw new Error(`${path}: profile должен быть объектом`);
  return checkProfile(profile as MatchProfile, path);
}

/**
 * Saves an updated `profile` to `worklooker.local.json`, preserving `disabledSources`
 * and any other local settings.
 */
export function saveProfile(profile: unknown): MatchProfile {
  const targetPath = localConfigFile();
  const checked = validateProfile(profile, targetPath);
  const config = readLocalConfig();
  writeFileSync(targetPath, `${JSON.stringify({ ...config, profile: checked }, null, 2)}\n`);
  return checked;
}

/** The local profile, or the example one while the user has not made their own. */
export function readProfile(): { profile: MatchProfile; isExample: boolean } {
  const targetPath = localConfigFile();
  const local = readLocalConfig().profile;
  if (local) return { profile: validateProfile(local, targetPath), isExample: false };
  const example = readJson(exampleConfigPath)?.profile;
  if (!example) throw new Error(`Нет профиля: создайте ${localConfigPath} по образцу ${exampleConfigPath}`);
  return { profile: validateProfile(example, exampleConfigPath), isExample: true };
}
