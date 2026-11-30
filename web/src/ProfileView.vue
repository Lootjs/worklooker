<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import type { DropReason, MatchProfile, ProfileSaveResult, ProfileState, SavedVacancy } from "../../src/api";
import { createRater } from "../../src/match";
import { percent, plural } from "./format";

type Notice = { text: string; tone?: "info" | "warning" | "error"; retry?: () => void };
type PhraseKey = "roles" | "field" | "seniority" | "skills" | "excludeRoles" | "blockers" | "workCountries";
type FlagKey = "remoteOnly" | "preferRussian" | "excludeRussia" | "excludeUSA";
type PreviewBucket = DropReason | "likedDropped";

const props = defineProps<{ vacancies: SavedVacancy[] }>();
const emit = defineEmits<{
  notice: [notice: Notice];
  saved: [result: ProfileSaveResult];
}>();

const loading = ref(true);
const saving = ref(false);
const isExample = ref(false);
const savedSnapshot = ref("");
const draft = ref<MatchProfile>();
const inputs = ref<Record<PhraseKey, string>>({
  roles: "",
  field: "",
  seniority: "",
  skills: "",
  excludeRoles: "",
  blockers: "",
  workCountries: "",
});
const openBucket = ref<PreviewBucket>();

const dropLabels: Record<DropReason, string> = {
  notTargetRole: "не целевая роль",
  notRemote: "не удалёнка",
  russia: "РФ",
  usa: "США",
  country: "страна",
  excludedRole: "исключённая роль",
  blocker: "блокер",
  lowScore: "низкая оценка",
};

const roleAndStackFields: Array<{ key: PhraseKey; label: string; hint: string; placeholder: string }> = [
  {
    key: "roles",
    label: "Целевые роли",
    hint: "Ищутся в заголовке вакансии (+7 к оценке). Звёздочка в конце пропускает окончания: руководител*",
    placeholder: "tech lead, техлид*",
  },
  {
    key: "field",
    label: "Область",
    hint: "Ищется в заголовке: старшие роли в вашей области попадают «на просмотр» (+3)",
    placeholder: "frontend, фронтенд*, typescript",
  },
  {
    key: "seniority",
    label: "Уровень",
    hint: "Слова опыта в заголовке и описании (+1 к оценке)",
    placeholder: "senior, staff, lead",
  },
  {
    key: "skills",
    label: "Навыки и стек",
    hint: "Совпадения в тексте добавляют до +4 баллов и показываются в плашках причин",
    placeholder: "TypeScript, Vue, Node.js",
  },
];

const exclusionFields: Array<{ key: PhraseKey; label: string; hint: string; placeholder: string }> = [
  {
    key: "excludeRoles",
    label: "Исключённые роли",
    hint: "Отсев по заголовку вакансии",
    placeholder: "junior, intern, стажёр*",
  },
  {
    key: "blockers",
    label: "Блокеры в тексте и компаниях",
    hint: "Ниши и работодатели, которые отсеиваются при упоминании в любом месте карточки",
    placeholder: "гемблинг*, web3, аутстафф*",
  },
  {
    key: "workCountries",
    label: "Допустимые страны найма",
    hint: "На английском, как пишут сайты. Пустой список — не отсеивать по странам источника",
    placeholder: "Kazakhstan, Serbia",
  },
];

const switches: Array<{ key: FlagKey; label: string; hint: string }> = [
  { key: "remoteOnly", label: "Только удалённый формат", hint: "Отсеивать офис и гибрид" },
  { key: "preferRussian", label: "Приоритет русскоязычной среде", hint: "Добавлять +2 балла карточкам с признаком русского языка" },
  { key: "excludeRussia", label: "Исключать работодателей из РФ", hint: "Отсеивать ТК РФ, ДМС, ООО и крупные российские компании" },
  { key: "excludeUSA", label: "Исключать найм только по США", hint: "Отсеивать US-only и требование разрешения на работу в США" },
];

function normalizedProfile(profile: MatchProfile): MatchProfile {
  return {
    roles: [...profile.roles],
    field: [...profile.field],
    seniority: [...profile.seniority],
    skills: [...profile.skills],
    remoteOnly: Boolean(profile.remoteOnly),
    preferRussian: Boolean(profile.preferRussian),
    minScore: Math.max(1, Math.round(Number(profile.minScore) || 6)),
    excludeRoles: [...(profile.excludeRoles ?? [])],
    blockers: [...(profile.blockers ?? [])],
    excludeRussia: Boolean(profile.excludeRussia),
    excludeUSA: Boolean(profile.excludeUSA),
    workCountries: [...(profile.workCountries ?? [])],
    maxAgeDays: Math.max(1, Math.round(Number(profile.maxAgeDays) || 30)),
  };
}

function serialize(profile: MatchProfile | undefined): string {
  return profile ? JSON.stringify(normalizedProfile(profile)) : "";
}

const isDirty = computed(() => Boolean(draft.value) && serialize(draft.value) !== savedSnapshot.value);

interface ExampleItem {
  id: string;
  title: string;
  company?: string;
  url: string;
  detail?: string;
  status: SavedVacancy["status"];
}

const preview = computed(() => {
  if (!draft.value) return undefined;
  const rate = createRater(normalizedProfile(draft.value));
  const droppedByReason = new Map<DropReason, { count: number; examples: ExampleItem[] }>();
  const likedDropped: ExampleItem[] = [];
  let matchedTotal = 0;
  let queuedTotal = 0;
  let queuedKept = 0;
  let likedTotal = 0;
  let likedKept = 0;
  let rejectedTotal = 0;
  let rejectedDropped = 0;

  for (const vacancy of props.vacancies) {
    if (vacancy.status === "new") queuedTotal += 1;
    if (vacancy.status === "liked") likedTotal += 1;
    if (vacancy.status === "rejected") rejectedTotal += 1;

    const verdict = rate(vacancy);
    if ("vacancy" in verdict) {
      matchedTotal += 1;
      if (vacancy.status === "new") queuedKept += 1;
      if (vacancy.status === "liked") likedKept += 1;
      continue;
    }

    if (vacancy.status === "rejected") rejectedDropped += 1;
    if (vacancy.status === "liked") {
      likedDropped.push({
        id: vacancy.id,
        title: vacancy.title,
        company: vacancy.company,
        url: vacancy.url,
        detail: verdict.detail ?? dropLabels[verdict.dropped],
        status: vacancy.status,
      });
    }
    const group = droppedByReason.get(verdict.dropped) ?? { count: 0, examples: [] };
    group.count += 1;
    if (group.examples.length < 16) {
      group.examples.push({
        id: vacancy.id,
        title: vacancy.title,
        company: vacancy.company,
        url: vacancy.url,
        detail: verdict.detail,
        status: vacancy.status,
      });
    }
    droppedByReason.set(verdict.dropped, group);
  }

  const groups = [...droppedByReason.entries()]
    .map(([reason, group]) => ({ reason, ...group }))
    .sort((a, b) => b.count - a.count);

  return {
    total: props.vacancies.length,
    matchedTotal,
    queuedTotal,
    queuedKept,
    queuedDropped: queuedTotal - queuedKept,
    likedTotal,
    likedKept,
    likedDropped,
    rejectedTotal,
    rejectedDropped,
    groups,
  };
});

function shareWidth(count: number, total: number): string {
  return total ? `max(3px, ${(count / total) * 100}%)` : "0%";
}

function toggleBucket(bucket: PreviewBucket): void {
  openBucket.value = openBucket.value === bucket ? undefined : bucket;
}

const activePanel = computed((): { title: string; count: number; examples: ExampleItem[] } | undefined => {
  const stats = preview.value;
  const bucket = openBucket.value;
  if (!stats || !bucket) return undefined;
  if (bucket === "likedDropped") {
    if (!stats.likedDropped.length) return undefined;
    return { title: "Лайкнутые, не проходящие черновик профиля", count: stats.likedDropped.length, examples: stats.likedDropped.slice(0, 16) };
  }
  const found = stats.groups.find((group) => group.reason === bucket);
  return found ? { title: dropLabels[bucket], count: found.count, examples: found.examples } : undefined;
});

function phrasesOf(key: PhraseKey): string[] {
  return (draft.value?.[key] ?? []) as string[];
}

function addPhrases(key: PhraseKey): void {
  if (!draft.value) return;
  const raw = inputs.value[key];
  if (!raw.trim()) return;
  const current = phrasesOf(key);
  const lower = new Set(current.map((item) => item.toLowerCase()));
  const additions = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part && !lower.has(part.toLowerCase()));
  if (additions.length) {
    draft.value = { ...draft.value, [key]: [...current, ...additions] };
  }
  inputs.value[key] = "";
}

function removePhrase(key: PhraseKey, index: number): void {
  if (!draft.value) return;
  const next = phrasesOf(key).filter((_, idx) => idx !== index);
  draft.value = { ...draft.value, [key]: next };
}

function toggleFlag(key: FlagKey): void {
  if (!draft.value) return;
  draft.value = { ...draft.value, [key]: !draft.value[key] };
}

function resetDraft(): void {
  if (!savedSnapshot.value) return;
  draft.value = JSON.parse(savedSnapshot.value) as MatchProfile;
  openBucket.value = undefined;
}

async function load(): Promise<void> {
  loading.value = true;
  try {
    const response = await fetch("/api/profile");
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const state = await response.json() as ProfileState;
    const clean = normalizedProfile(state.profile);
    draft.value = clean;
    savedSnapshot.value = serialize(clean);
    isExample.value = state.isExample;
  } catch {
    emit("notice", { text: "Не удалось загрузить профиль: локальный API не отвечает.", tone: "error", retry: () => void load() });
  } finally {
    loading.value = false;
  }
}

async function save(): Promise<void> {
  if (!draft.value || saving.value) return;
  // Flush any phrase typed into an input box that the user forgot to press Enter on.
  for (const key of Object.keys(inputs.value) as PhraseKey[]) {
    if (inputs.value[key].trim()) addPhrases(key);
  }
  if (!draft.value.roles.length) {
    emit("notice", { text: "Добавьте хотя бы одну целевую роль перед сохранением профиля.", tone: "warning" });
    return;
  }
  saving.value = true;
  try {
    const payload = normalizedProfile(draft.value);
    const response = await fetch("/api/profile", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ profile: payload }),
    });
    if (!response.ok) {
      const err = await response.json().catch(() => ({ error: `HTTP ${response.status}` })) as { error?: string };
      throw new Error(err.error ?? `HTTP ${response.status}`);
    }
    const result = await response.json() as ProfileSaveResult;
    const clean = normalizedProfile(result.profile);
    draft.value = clean;
    savedSnapshot.value = serialize(clean);
    isExample.value = false;
    emit("saved", result);
    const droppedNote = result.dropped
      ? ` убрано из очереди: ${result.dropped}, осталось: ${result.kept}.`
      : ` в очереди: ${result.kept}.`;
    emit("notice", { text: `Профиль сохранён в worklooker.local.json —${droppedNote}` });
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : "локальный API не ответил";
    emit("notice", { text: `Не удалось сохранить профиль: ${detail}`, tone: "error", retry: () => void save() });
  } finally {
    saving.value = false;
  }
}

onMounted(load);
</script>

<template>
  <section class="sources" aria-label="Профиль">
    <div v-if="loading" class="state">Загружаем профиль…</div>
    <form v-else-if="draft" class="source-sheet profile-sheet" @submit.prevent="save">
      <header class="source-summary">
        <h1>Профиль</h1>
        <p>{{ isExample ? "Сейчас работает шаблон worklooker.example.json — сохранение создаст ваш worklooker.local.json" : "Локальные правила оценки в worklooker.local.json" }}</p>
      </header>

      <section v-if="preview && preview.total" class="source-group" aria-labelledby="profile-preview-heading">
        <h2 id="profile-preview-heading">Проверка на собранной базе <span>{{ preview.total }} {{ plural(preview.total, "вакансия", "вакансии", "вакансий") }}</span></h2>
        <div class="profile-preview-card">
          <div class="source-yield">
            <p class="yield-figure">
              <strong>{{ percent(preview.matchedTotal / preview.total) }}</strong>
              проходит черновик · очередь: {{ preview.queuedKept }} из {{ preview.queuedTotal }} · лайкнутые: {{ preview.likedKept }} из {{ preview.likedTotal }} · отсекает архив: {{ preview.rejectedDropped }} из {{ preview.rejectedTotal }}
            </p>
            <div class="yield-bar" aria-hidden="true">
              <span v-if="preview.matchedTotal" class="yield-pass" :style="{ flexBasis: shareWidth(preview.matchedTotal, preview.total) }"></span>
              <span v-for="(group, index) in preview.groups" :key="group.reason" class="yield-drop" :data-shade="Math.min(index, 3)" :style="{ flexBasis: shareWidth(group.count, preview.total) }"></span>
            </div>
            <ul class="yield-legend" aria-label="Причины отсева на собранной базе">
              <li v-if="preview.likedDropped.length">
                <button type="button" :aria-expanded="openBucket === 'likedDropped'" @click="toggleBucket('likedDropped')">
                  <span class="swatch swatch-alert" aria-hidden="true"></span>
                  <span class="legend-label">задето лайкнутых</span>
                  <span class="legend-count">{{ preview.likedDropped.length }}</span>
                </button>
              </li>
              <li v-for="(group, index) in preview.groups" :key="group.reason">
                <button type="button" :aria-expanded="openBucket === group.reason" @click="toggleBucket(group.reason)">
                  <span class="swatch" :data-shade="Math.min(index, 3)" aria-hidden="true"></span>
                  <span class="legend-label">{{ dropLabels[group.reason] }}</span>
                  <span class="legend-count">{{ group.count }}</span>
                </button>
              </li>
            </ul>
          </div>

          <div v-if="activePanel" class="drop-panel">
            <header>
              <h4>{{ activePanel.title }} <span>{{ activePanel.count }}</span></h4>
              <button type="button" class="text-action" @click="openBucket = undefined">Свернуть</button>
            </header>
            <ul>
              <li v-for="example in activePanel.examples" :key="example.id">
                <a :href="example.url" target="_blank" rel="noreferrer">{{ example.title }}<template v-if="example.company"> — {{ example.company }}</template></a>
                <span v-if="example.detail" class="drop-detail">«{{ example.detail }}»</span>
              </li>
            </ul>
          </div>
        </div>
      </section>

      <section class="source-group" aria-labelledby="profile-roles-heading">
        <h2 id="profile-roles-heading">Роли, уровень и стек</h2>
        <div class="profile-fields">
          <div v-for="field in roleAndStackFields" :key="field.key" class="field-card">
            <label class="field-title" :for="`input-${field.key}`">{{ field.label }}</label>
            <p class="field-hint">{{ field.hint }}</p>
            <ul v-if="phrasesOf(field.key).length" class="phrase-list" :aria-label="field.label">
              <li v-for="(phrase, index) in phrasesOf(field.key)" :key="`${phrase}-${index}`" class="phrase-chip">
                <span>{{ phrase }}</span>
                <button type="button" :aria-label="`Удалить «${phrase}»`" @click="removePhrase(field.key, index)">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
                </button>
              </li>
            </ul>
            <div class="phrase-add">
              <input
                :id="`input-${field.key}`"
                v-model="inputs[field.key]"
                type="text"
                :placeholder="field.placeholder"
                @keydown.enter.prevent="addPhrases(field.key)"
              />
              <button type="button" class="secondary" @click="addPhrases(field.key)">Добавить</button>
            </div>
          </div>
        </div>
      </section>

      <section class="source-group" aria-labelledby="profile-rules-heading">
        <h2 id="profile-rules-heading">Условия и пороги</h2>
        <div class="profile-switches">
          <div v-for="item in switches" :key="item.key" class="switch-card">
            <div class="switch-copy">
              <h3>{{ item.label }}</h3>
              <p>{{ item.hint }}</p>
            </div>
            <button
              type="button"
              role="switch"
              class="source-switch"
              :aria-checked="Boolean(draft[item.key])"
              :aria-label="item.label"
              @click="toggleFlag(item.key)"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5 10 17.5 19 7.5" v-if="draft[item.key]" /><path d="M6 6l12 12M18 6 6 18" v-else /></svg>
            </button>
          </div>
        </div>

        <div class="profile-numbers">
          <div class="field-card">
            <label class="field-title" for="profile-min-score">Проходной балл (minScore)</label>
            <p class="field-hint">6 оставляет старшие роли в вашей области «на просмотр»; 9 — только хорошее и сильное соответствие</p>
            <input id="profile-min-score" v-model.number="draft.minScore" class="number-input" type="number" min="1" max="20" />
          </div>
          <div class="field-card">
            <label class="field-title" for="profile-max-age">Свежесть постов в каналах, дней</label>
            <p class="field-hint">Отсекает старые посты в Telegram; карьерные доски компаний хранят только открытые вакансии</p>
            <input id="profile-max-age" v-model.number="draft.maxAgeDays" class="number-input" type="number" min="1" max="365" />
          </div>
        </div>
      </section>

      <section class="source-group" aria-labelledby="profile-exclusions-heading">
        <h2 id="profile-exclusions-heading">Исключения и страны</h2>
        <div class="profile-fields">
          <div v-for="field in exclusionFields" :key="field.key" class="field-card">
            <label class="field-title" :for="`input-${field.key}`">{{ field.label }}</label>
            <p class="field-hint">{{ field.hint }}</p>
            <ul v-if="phrasesOf(field.key).length" class="phrase-list" :aria-label="field.label">
              <li v-for="(phrase, index) in phrasesOf(field.key)" :key="`${phrase}-${index}`" class="phrase-chip">
                <span>{{ phrase }}</span>
                <button type="button" :aria-label="`Удалить «${phrase}»`" @click="removePhrase(field.key, index)">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
                </button>
              </li>
            </ul>
            <div class="phrase-add">
              <input
                :id="`input-${field.key}`"
                v-model="inputs[field.key]"
                type="text"
                :placeholder="field.placeholder"
                @keydown.enter.prevent="addPhrases(field.key)"
              />
              <button type="button" class="secondary" @click="addPhrases(field.key)">Добавить</button>
            </div>
          </div>
        </div>
      </section>

      <footer class="profile-actions" :class="{ 'is-dirty': isDirty }">
        <p class="profile-dirty-state">
          <template v-if="isDirty">Есть несохранённые изменения<template v-if="preview && preview.queuedDropped"> · уберут из очереди: {{ preview.queuedDropped }}</template></template>
          <template v-else>Профиль синхронизирован</template>
        </p>
        <div class="decision-dock">
          <button v-if="isDirty" type="button" class="secondary" :disabled="saving" @click="resetDraft">Сбросить</button>
          <button type="submit" class="like" :disabled="!isDirty || saving">{{ saving ? "Сохраняем…" : "Сохранить профиль" }}</button>
        </div>
      </footer>
    </form>
  </section>
</template>
