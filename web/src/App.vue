<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import type { CollectionStatus, SavedVacancy as Vacancy, VacancyStatus as Status } from "../../src/api";
import { ageLabel, formatAgo, formatDateTime, likedLabel } from "./format";
import RadarIcon from "./RadarIcon.vue";
import ProfileView from "./ProfileView.vue";
import SourcesView from "./SourcesView.vue";

type View = "new" | "liked" | "sources" | "profile";

/** Lines a folded description shows; style.css uses the same number. */
const foldedLines = 6;

/**
 * Measures a description for folding. `is-clipped` marks text longer than the
 * folded lines, so only text that really continues dissolves; `--full-height`
 * is the text's own height, so unfolding and folding animate between two real
 * heights instead of from a far-off ceiling. Rechecked whenever its size changes.
 */
const clippedObservers = new WeakMap<HTMLElement, ResizeObserver>();
function markClipped(element: HTMLElement): void {
  const folded = foldedLines * parseFloat(getComputedStyle(element).lineHeight);
  element.style.setProperty("--full-height", `${element.scrollHeight}px`);
  element.classList.toggle("is-clipped", element.scrollHeight > folded + 1);
}
const vClipped = {
  mounted(element: HTMLElement): void {
    markClipped(element);
    const observer = new ResizeObserver(() => markClipped(element));
    observer.observe(element);
    clippedObservers.set(element, observer);
  },
  updated: markClipped,
  unmounted(element: HTMLElement): void {
    clippedObservers.get(element)?.disconnect();
  },
};

const view = ref<View>("new");
const vacancies = ref<Vacancy[]>([]);
const loading = ref(true);
/** Collections run outside the page; this is what the API last said about them. */
const collection = ref<CollectionStatus>();
const collecting = computed(() => collection.value?.collecting ?? false);
/** Ticks with each status check, so "12 мин назад" stays current. */
const now = ref(Date.now());
/**
 * One status message at a time, shown in-flow under the top bar, always with a
 * close button. Information fades quickly, warnings a little later; errors stay
 * until dismissed or retried.
 */
type Notice = { text: string; tone: "info" | "warning" | "error"; action?: { label: string; run: () => void } };
const notice = ref<Notice>();
const noticeLifetimeMs: Record<Notice["tone"], number | undefined> = { info: 6_000, warning: 12_000, error: undefined };
let noticeTimer = 0;
function say(text: string, tone: Notice["tone"] = "info", action?: Notice["action"]): void {
  window.clearTimeout(noticeTimer);
  notice.value = { text, tone, action };
  const lifetime = noticeLifetimeMs[tone];
  if (lifetime) noticeTimer = window.setTimeout(() => { notice.value = undefined; }, lifetime);
}
function dismissNotice(): void {
  window.clearTimeout(noticeTimer);
  notice.value = undefined;
}
function runNoticeAction(): void {
  const action = notice.value?.action;
  dismissNotice();
  action?.run();
}
const touchStart = ref<number>();
const expanded = ref(false);

type FitTone = "strong" | "good" | "review";
function fitTone(score: number): FitTone {
  if (score >= 12) return "strong";
  if (score >= 9) return "good";
  return "review";
}
function fitRank(score: number): number {
  if (score >= 12) return 2;
  if (score >= 9) return 1;
  return 0;
}
function fitLabel(score: number): string {
  return { strong: "сильное соответствие", good: "хорошее соответствие", review: "на просмотр" }[fitTone(score)];
}

/** Queue order: fit tier first (strong → good → review), then newest publication date. */
function compareQueue(a: Vacancy, b: Vacancy): number {
  const tierDiff = fitRank(b.score) - fitRank(a.score);
  if (tierDiff) return tierDiff;
  const dateDiff = (b.publishedAt ?? b.fetchedAt).localeCompare(a.publishedAt ?? a.fetchedAt);
  if (dateDiff) return dateDiff;
  return b.score - a.score || a.title.localeCompare(b.title);
}

/**
 * Keeps the currently open card at index 0 across background refreshes until
 * the user decides on it or leaves the queue tab, so a stronger match arriving
 * mid-read never swaps out from under the cursor.
 */
const pinnedQueueId = ref<string>();
const queuedCards = computed(() => {
  const ordered = vacancies.value.filter((vacancy) => vacancy.status === "new").sort(compareQueue);
  const pinned = pinnedQueueId.value ? ordered.findIndex((vacancy) => vacancy.id === pinnedQueueId.value) : -1;
  return pinned > 0 ? [ordered[pinned], ...ordered.slice(0, pinned), ...ordered.slice(pinned + 1)] : ordered;
});
const current = computed(() => queuedCards.value[0]);
// Each card in the queue starts folded. Tied to the card itself, not to server
// replies: a rejection is sent only when its undo window closes, by which time
// the next card may already be open for reading.
watch(() => current.value?.id, (id) => {
  if (view.value === "new") pinnedQueueId.value = id;
  expanded.value = false;
});
const queueCount = computed(() => queuedCards.value.length);
const likedCount = computed(() => vacancies.value.filter((vacancy) => vacancy.status === "liked").length);

// Liked jobs read as a scrolling feed, freshest like first: the card nearest
// the middle is in focus, the others are blurred and drift away from it.
// Titles, authors and descriptions arrive ready from the collector.
const likedCards = computed(() => vacancies.value
  .filter((vacancy) => vacancy.status === "liked")
  .sort((a, b) => (b.decidedAt ?? "").localeCompare(a.decidedAt ?? "")));
const feedEl = ref<HTMLElement>();
const focusIndex = ref(0);
const focusedLiked = computed(() => likedCards.value[focusIndex.value]);
/** The liked card showing its full text; only the focused one may expand. */
const likedExpandedId = ref<string>();
/** The liked card whose "remove" menu is open. */
const removeMenuId = ref<string>();
watch(focusIndex, async () => {
  removeMenuId.value = undefined;
  const expandedId = likedExpandedId.value;
  if (!expandedId) return;
  // A taller card shifts the feed, so it folds back as soon as focus moves on.
  // The fold is instant, and when the card sits above the screen's middle the
  // scroll moves by the height it lost, so what the user reads stays put.
  const feed = feedEl.value;
  const card = feedCards()[likedCards.value.findIndex((item) => item.id === expandedId)];
  const before = card?.offsetHeight ?? 0;
  const above = !!(card && feed && card.offsetTop + before / 2 < feed.scrollTop + feed.clientHeight / 2);
  card?.classList.add("folding-now");
  likedExpandedId.value = undefined;
  await nextTick();
  if (feed && card && above) feed.scrollTop -= before - card.offsetHeight;
  requestAnimationFrame(() => card?.classList.remove("folding-now"));
});

function toggleLikedDetails(vacancy: Vacancy): void {
  const expanding = likedExpandedId.value !== vacancy.id;
  likedExpandedId.value = expanding ? vacancy.id : undefined;
}

function toggleRemoveMenu(vacancy: Vacancy): void {
  removeMenuId.value = removeMenuId.value === vacancy.id ? undefined : vacancy.id;
}
function closeRemoveMenu(event: MouseEvent): void {
  if (removeMenuId.value && !(event.target as Element | null)?.closest(".remove-split")) removeMenuId.value = undefined;
}
/** Out of the liked list: back to the queue at once, or rejected with the usual undo window. */
function removeLiked(vacancy: Vacancy, to: "new" | "rejected"): void {
  removeMenuId.value = undefined;
  if (to === "rejected") reject(vacancy);
  else void setStatus("new", false, vacancy);
}
const showFeed = computed(() => view.value === "liked" && !loading.value && likedCards.value.length > 0);
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

// Geometry comes from layout offsets, never getBoundingClientRect: the blur and
// drift transforms live on an inner element, so a card's box stays where the
// scroll snap expects it and the focused card does not settle back after centring.
function feedCards(): HTMLElement[] {
  return Array.from(feedEl.value?.querySelectorAll<HTMLElement>(".liked-card") ?? []);
}

/**
 * Cards never overlap, so their centres are ordered. A binary search finds the
 * one spanning the feed middle — or the closest neighbour in the gap — without
 * measuring every card on each animation frame.
 */
function focusedCardIndex(cards: HTMLElement[], middle: number): number {
  let lower = 0;
  let upper = cards.length - 1;

  while (lower <= upper) {
    const index = Math.floor((lower + upper) / 2);
    const card = cards[index];
    const top = card.offsetTop;
    const bottom = top + card.offsetHeight;

    if (middle < top) upper = index - 1;
    else if (middle > bottom) lower = index + 1;
    else return index;
  }

  const neighbours = [lower - 1, lower].filter((index) => index >= 0 && index < cards.length);
  return neighbours.reduce((closest, index) => {
    const card = cards[index];
    const distance = Math.abs(card.offsetTop + card.offsetHeight / 2 - middle);
    const closestCard = cards[closest];
    const closestDistance = Math.abs(closestCard.offsetTop + closestCard.offsetHeight / 2 - middle);
    return distance < closestDistance ? index : closest;
  }, neighbours[0] ?? 0);
}

let feedFrame = 0;
function onFeedScroll(): void {
  if (feedFrame) return;
  feedFrame = requestAnimationFrame(() => {
    feedFrame = 0;
    const feed = feedEl.value;
    if (!feed) return;
    const middle = feed.scrollTop + feed.clientHeight / 2;
    const cards = feedCards();
    focusIndex.value = focusedCardIndex(cards, middle);
  });
}

function focusLiked(index: number): void {
  const feed = feedEl.value;
  const count = likedCards.value.length;
  if (!feed || !count) return;
  const next = Math.min(Math.max(index, 0), count - 1);
  const target = feedCards()[next];
  focusIndex.value = next;
  if (!target) return;
  const top = target.offsetTop - (feed.clientHeight - target.offsetHeight) / 2;
  feed.scrollTo({ top, behavior: reducedMotion.matches ? "auto" : "smooth" });
}

/** A blurred card is not actionable: the first click only brings it into focus. */
function onLikedCardClick(event: MouseEvent, index: number): void {
  if (index === focusIndex.value) return;
  event.preventDefault();
  event.stopPropagation();
  focusLiked(index);
}

const viewTitles: Record<View, string> = { new: "Очередь", liked: "Лайкнутые", sources: "Источники", profile: "Профиль" };
watch(view, (next) => { document.title = `${viewTitles[next]} | WorkLooker`; }, { immediate: true });

watch(view, async (next) => {
  expanded.value = false;
  if (next === "new") {
    pinnedQueueId.value = current.value?.id;
    return;
  }
  pinnedQueueId.value = undefined;
  if (next !== "liked") return;
  focusIndex.value = 0;
  await nextTick();
  feedEl.value?.scrollTo({ top: 0 });
});
watch(() => likedCards.value.length, (count) => {
  if (focusIndex.value > count - 1) focusIndex.value = Math.max(count - 1, 0);
});

// Bumped on every decision: a list fetched while a decision was in flight may
// still contain the old status, so it is discarded and fetched again.
let decisionVersion = 0;
async function refresh(): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const version = decisionVersion;
    const fresh = await fetch("/api/vacancies").then((response) => response.json()) as Vacancy[];
    if (version === decisionVersion) return void (vacancies.value = withPendingReject(fresh));
  }
}

/*
 * Rejection is permanent, so it is held locally for a few seconds first: the
 * card leaves the queue at once, and the request is sent only when the undo
 * window closes (or the page is closed).
 */
const undoWindowMs = 5_000;
/** `previous` is where an undo puts the card back: the queue or the liked list. */
type PendingReject = { vacancy: Vacancy; title: string; previous: Status; timer: number };
const pendingReject = ref<PendingReject>();

function withLocalStatus(list: Vacancy[], id: string, status: Status): Vacancy[] {
  return list.map((vacancy) => vacancy.id === id ? { ...vacancy, status } : vacancy);
}
/** A refresh during the undo window must not bring the card back. */
function withPendingReject(list: Vacancy[]): Vacancy[] {
  return pendingReject.value ? withLocalStatus(list, pendingReject.value.vacancy.id, "rejected") : list;
}

function reject(target: Vacancy | undefined = current.value): void {
  if (!target) return;
  flushPendingReject();
  pendingReject.value = { vacancy: target, title: target.title, previous: target.status, timer: window.setTimeout(() => flushPendingReject(), undoWindowMs) };
  vacancies.value = withLocalStatus(vacancies.value, target.id, "rejected");
}

function undoReject(): void {
  const pending = pendingReject.value;
  if (!pending) return;
  window.clearTimeout(pending.timer);
  pendingReject.value = undefined;
  if (pending.previous === "new") pinnedQueueId.value = pending.vacancy.id;
  vacancies.value = withLocalStatus(vacancies.value, pending.vacancy.id, pending.previous);
}

function flushPendingReject(keepalive = false): void {
  const pending = pendingReject.value;
  if (!pending) return;
  window.clearTimeout(pending.timer);
  pendingReject.value = undefined;
  void setStatus("rejected", false, pending.vacancy, keepalive);
}

// Sources finish close together; coalesce their refreshes into one at a time.
let refreshing: Promise<void> | undefined;
let refreshAgain = false;
function scheduleRefresh(): void {
  if (refreshing) return void (refreshAgain = true);
  refreshing = refresh().catch(() => undefined).finally(() => {
    refreshing = undefined;
    if (refreshAgain) { refreshAgain = false; scheduleRefresh(); }
  });
}

async function load(): Promise<void> {
  loading.value = true;
  try {
    const response = await fetch("/api/vacancies");
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    vacancies.value = withPendingReject(await response.json() as Vacancy[]);
    if (notice.value?.action?.run === load) dismissNotice();
  } catch {
    say("Не удалось загрузить вакансии: локальный API не отвечает. Проверьте, что запущен pnpm dev.", "error", { label: "Повторить", run: load });
  } finally { loading.value = false; }
}

const statusVerb: Record<Status, string> = { new: "вернуть в очередь", liked: "сохранить", rejected: "отклонить" };

async function setStatus(status: Status, open = false, target: Vacancy | undefined = current.value, keepalive = false): Promise<void> {
  if (!target) return;
  if (open) openInBackground(target.url);
  decisionVersion += 1;
  try {
    const response = await fetch(`/api/vacancies/${target.id}/status`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status }), keepalive });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const changed = await response.json() as Vacancy;
    decisionVersion += 1;
    vacancies.value = vacancies.value.map((vacancy) => vacancy.id === changed.id ? changed : vacancy);
  } catch {
    // Show the card in its saved state again, and offer to retry the exact decision.
    const title = target.title;
    vacancies.value = withLocalStatus(vacancies.value, target.id, target.status);
    say(`Не удалось ${statusVerb[status]} «${title}»: локальный API не ответил.`, "error", { label: "Повторить", run: () => void setStatus(status, false, target) });
  }
}

function openInBackground(url: string): void {
  const opened = window.open(url, "_blank");
  if (!opened) return;
  opened.opener = null;
  opened.blur();
  window.focus();
}

/** Bumped after each collection, so the sources view reloads its reports. */
const collectedVersion = ref(0);
function onChildNotice({ text, tone = "info", retry }: { text: string; tone?: "info" | "warning" | "error"; retry?: () => void }): void {
  say(text, tone, retry ? { label: "Повторить", run: retry } : undefined);
}
function onProfileSaved(): void {
  pinnedQueueId.value = undefined;
  scheduleRefresh();
}

/**
 * A collection from `pnpm dev` or the scheduler changes the data behind the
 * page's back. The status is checked on return to the tab and every half
 * minute while it is visible; a new version brings new cards in at the end of
 * the queue (the store appends them), so the open card stays where it is.
 */
const statusPollMs = 30_000;
let seenVersion: string | undefined;
let statusTimer = 0;
async function checkCollection(): Promise<void> {
  try {
    const response = await fetch("/api/status");
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const status = await response.json() as CollectionStatus;
    now.value = Date.now();
    if (seenVersion !== undefined && status.version !== seenVersion) {
      scheduleRefresh();
      collectedVersion.value += 1;
    }
    seenVersion = status.version;
    collection.value = status;
  } catch {
    // A silent API already shows up as a failed load or decision.
  }
}
function onVisibility(): void {
  if (document.visibilityState === "visible") void checkCollection();
}
const collectLabel = computed(() => {
  if (collecting.value) return "Идёт сбор…";
  const last = collection.value?.lastCollectedAt;
  return last ? formatAgo(last, now.value) : "сбора не было";
});
const collectTitle = computed(() => {
  const last = collection.value?.lastCollectedAt;
  return last ? `Последний сбор: ${formatDateTime(last)}` : "Вакансии ещё не собирались";
});

function onKey(event: KeyboardEvent): void {
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
  // Browser shortcuts (Alt+← is Back, Ctrl+L is the address bar) must never decide a vacancy.
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  // The sources and profile views have no card to decide on.
  if (view.value === "sources" || view.value === "profile") return;
  const key = event.key.toLowerCase();
  if (view.value === "liked") {
    if (key === "escape") { removeMenuId.value = undefined; return; }
    if (key === "arrowdown" || key === "j") { event.preventDefault(); focusLiked(focusIndex.value + 1); return; }
    if (key === "arrowup" || key === "k") { event.preventDefault(); focusLiked(focusIndex.value - 1); return; }
    if (event.repeat || !focusedLiked.value) return;
    // U and X here take the focused card out of the list; undo is the toast's button.
    if (key === "u") removeLiked(focusedLiked.value, "new");
    if (key === "x") removeLiked(focusedLiked.value, "rejected");
    if (key === "arrowright" || key === "o") openInBackground(focusedLiked.value.url);
    return;
  }
  // A held key would otherwise decide a whole run of cards.
  if (event.repeat) return;
  if (key === "u") return undoReject();
  if (key === "arrowright" || key === "l") void setStatus("liked", true);
  if (key === "arrowleft" || key === "x") reject();
}
function onTouchStart(event: TouchEvent): void { touchStart.value = event.changedTouches[0]?.clientX; }
function onTouchEnd(event: TouchEvent): void {
  if (touchStart.value === undefined || view.value !== "new") return;
  const delta = event.changedTouches[0]?.clientX - touchStart.value;
  if (delta > 90) void setStatus("liked", true);
  if (delta < -90) reject();
  touchStart.value = undefined;
}
// Closing the tab inside the undo window still records the rejection.
function onPageHide(): void { flushPendingReject(true); }
onMounted(() => {
  void load();
  void checkCollection();
  statusTimer = window.setInterval(() => { if (document.visibilityState === "visible") void checkCollection(); }, statusPollMs);
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("keydown", onKey);
  window.addEventListener("pagehide", onPageHide);
  document.addEventListener("click", closeRemoveMenu);
});
onUnmounted(() => {
  window.clearInterval(statusTimer);
  document.removeEventListener("visibilitychange", onVisibility);
  window.removeEventListener("keydown", onKey);
  window.removeEventListener("pagehide", onPageHide);
  document.removeEventListener("click", closeRemoveMenu);
});
</script>

<template>
  <main class="app-shell" :class="{ 'feed-mode': showFeed }">
    <header class="topbar">
      <a class="wordmark" href="/" aria-label="Worklooker">worklooker</a>
      <nav aria-label="Разделы">
        <button :class="{ active: view === 'new' }" :aria-pressed="view === 'new'" @click="view = 'new'">Очередь <span>{{ queueCount }}</span></button>
        <button :class="{ active: view === 'liked' }" :aria-pressed="view === 'liked'" @click="view = 'liked'">Лайкнутые <span>{{ likedCount }}</span></button>
        <button :class="{ active: view === 'sources' }" :aria-pressed="view === 'sources'" @click="view = 'sources'">Источники</button>
        <button :class="{ active: view === 'profile' }" :aria-pressed="view === 'profile'" @click="view = 'profile'">Профиль</button>
      </nav>
      <!-- Collection is automatic: the bar only says when it last ran, or that it is running. -->
      <p class="collect-status" :title="collectTitle"><RadarIcon :sweeping="collecting" /><span v-if="!collecting" class="visually-hidden">Последний сбор: </span><span>{{ collectLabel }}</span></p>
    </header>

    <!-- Always mounted, so screen readers announce messages inserted into it. -->
    <div class="status-strip" role="status" aria-live="polite">
      <div v-if="notice" class="status-message" :data-tone="notice.tone">
        <p>{{ notice.text }}</p>
        <button v-if="notice.action" type="button" class="status-action" @click="runNoticeAction">{{ notice.action.label }}</button>
        <button type="button" class="status-close" aria-label="Закрыть сообщение" @click="dismissNotice"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button>
      </div>
    </div>

    <section v-if="showFeed" ref="feedEl" class="liked-feed" aria-label="Лайкнутые вакансии" @scroll.passive="onFeedScroll">
      <article
        v-for="(vacancy, index) in likedCards"
        :key="vacancy.id"
        class="liked-card"
        :class="{ focused: index === focusIndex, adjacent: Math.abs(index - focusIndex) === 1, before: index < focusIndex, after: index > focusIndex, expanded: likedExpandedId === vacancy.id }"
        :aria-current="index === focusIndex ? 'true' : undefined"
        @click.capture="onLikedCardClick($event, index)"
      >
        <!-- The visual card: blur and drift happen here, never on the snapped box. -->
        <div class="liked-card-body">
          <header class="vacancy-meta">
            <span class="meta-line"><span class="source">{{ vacancy.sourceName }}</span><span v-if="likedLabel(vacancy)" class="age">{{ likedLabel(vacancy) }}</span><span v-if="vacancy.closedAt" class="closed-mark" :title="`Не найдена при сборе ${formatDateTime(vacancy.closedAt)}`">· снята у источника</span></span>
            <span class="fit" :data-tone="fitTone(vacancy.score)">{{ fitLabel(vacancy.score) }}</span>
          </header>
          <p v-if="vacancy.author" class="author">Разместил: {{ vacancy.author }}</p>
          <h2>{{ vacancy.title }}</h2>
          <p v-if="vacancy.company" class="company">{{ vacancy.company }}</p>
          <ul class="reasons" aria-label="Почему вакансия подошла"><li v-for="reason in vacancy.reasons" :key="reason">{{ reason }}</li></ul>
          <!-- The description is its own disclosure: its last lines dissolve while folded. -->
          <button type="button" class="snippet" :aria-expanded="likedExpandedId === vacancy.id" :tabindex="index === focusIndex ? 0 : -1" @click="toggleLikedDetails(vacancy)">
            <span v-clipped class="snippet-text">{{ vacancy.snippet || 'Описание есть на странице вакансии.' }}</span>
          </button>
          <div class="details-reveal" :inert="likedExpandedId !== vacancy.id"><div class="details-clip">
            <dl class="details">
              <div><dt>Источник</dt><dd>{{ vacancy.sourceName }}</dd></div>
              <div v-if="vacancy.publishedAt"><dt>{{ vacancy.publishedAtSource === 'source' ? 'Опубликована' : 'Найдена' }}</dt><dd>{{ formatDateTime(vacancy.publishedAt) }}</dd></div>
              <div><dt>Последний сбор</dt><dd>{{ formatDateTime(vacancy.fetchedAt) }}</dd></div>
              <div v-if="vacancy.closedAt"><dt>У источника</dt><dd>Снята с публикации ({{ formatDateTime(vacancy.closedAt) }})</dd></div>
              <div><dt>Ссылка</dt><dd><a class="detail-link" :href="vacancy.url" target="_blank" rel="noreferrer" :tabindex="index === focusIndex ? 0 : -1">{{ vacancy.url }}</a></dd></div>
            </dl>
          </div></div>
          <!-- Same row as the queue card: the actions, on the right. -->
          <footer class="vacancy-actions">
            <div class="decision-dock">
              <!-- One way out of the list: back to the queue now, or rejected from the menu. -->
              <div class="remove-split">
                <button type="button" class="secondary" :tabindex="index === focusIndex ? 0 : -1" @click="removeLiked(vacancy, 'new')"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14 4 9l5-5" /><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" /></svg><span>В очередь</span><kbd aria-hidden="true">U</kbd></button>
                <button type="button" class="secondary remove-caret" aria-label="Другие действия" aria-haspopup="menu" :aria-expanded="removeMenuId === vacancy.id" :tabindex="index === focusIndex ? 0 : -1" @click="toggleRemoveMenu(vacancy)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg></button>
                <div v-if="removeMenuId === vacancy.id" class="remove-menu" role="menu">
                  <button type="button" role="menuitem" @click="removeLiked(vacancy, 'rejected')"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg><span>Отклонить</span><kbd aria-hidden="true">X</kbd></button>
                </div>
              </div>
              <a class="like" :href="vacancy.url" target="_blank" rel="noreferrer" :tabindex="index === focusIndex ? 0 : -1"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6" /><path d="M20 4 11 13" /><path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5" /></svg><span>Открыть<span class="wide-only"> вакансию</span></span><kbd aria-hidden="true">→</kbd></a>
            </div>
          </footer>
        </div>
      </article>
      <div v-if="!likedExpandedId" class="feed-help">
        <span class="feed-position" aria-live="polite">{{ focusIndex + 1 }} из {{ likedCards.length }}</span>
      </div>
    </section>

    <SourcesView v-else-if="view === 'sources'" :collected-version="collectedVersion" :now="now" @notice="onChildNotice" />
    <ProfileView v-else-if="view === 'profile'" :vacancies="vacancies" @notice="onChildNotice" @saved="onProfileSaved" />

    <section v-else class="feed" @touchstart.passive="onTouchStart" @touchend.passive="onTouchEnd">
      <div v-if="loading" class="state">Загружаем вашу очередь…</div>
      <div v-else-if="view === 'liked' || !current" class="state empty">
        <template v-if="view === 'new' && collecting">
          <span class="loader-ring" aria-hidden="true"></span>
          <h1>Ищем вакансии</h1>
          <p>Первые появятся здесь, как только ответит один из источников.</p>
        </template>
        <template v-else>
          <h1>{{ view === 'liked' ? 'Лайкнутых пока нет' : 'Очередь чиста' }}</h1>
          <p>{{ view === 'liked' ? 'Сохранённые вакансии появятся здесь.' : 'Новые вакансии появятся здесь после следующего сбора.' }}</p>
        </template>
      </div>
      <div v-else class="card-stack" :key="current.id">
        <article class="vacancy" :class="{ expanded }">
          <header class="vacancy-meta">
            <span class="meta-line"><span class="source">{{ current.sourceName }}</span><span v-if="ageLabel(current)" class="age">{{ ageLabel(current) }}</span></span>
            <span class="fit" :data-tone="fitTone(current.score)">{{ fitLabel(current.score) }}</span>
          </header>
          <div class="copy">
            <p v-if="current.author" class="author">Разместил: {{ current.author }}</p>
            <h1>{{ current.title }}</h1>
            <p v-if="current.company" class="company">{{ current.company }}</p>
            <ul class="reasons" aria-label="Почему вакансия в очереди"><li v-for="reason in current.reasons" :key="reason">{{ reason }}</li></ul>
            <!-- The description is its own disclosure: its last lines dissolve while folded. -->
            <button type="button" class="snippet" :aria-expanded="expanded" @click="expanded = !expanded">
              <span v-clipped class="snippet-text">{{ current.snippet || 'Описание есть на странице вакансии.' }}</span>
            </button>
            <div class="details-reveal" :inert="!expanded"><div class="details-clip">
              <dl class="details">
                <div><dt>Источник</dt><dd>{{ current.sourceName }}</dd></div>
                <div v-if="current.publishedAt"><dt>{{ current.publishedAtSource === 'source' ? 'Опубликована' : 'Найдена' }}</dt><dd>{{ formatDateTime(current.publishedAt) }}</dd></div>
                <div><dt>Последний сбор</dt><dd>{{ formatDateTime(current.fetchedAt) }}</dd></div>
                <div><dt>Ссылка</dt><dd><a class="detail-link" :href="current.url" target="_blank" rel="noreferrer">{{ current.url }}</a></dd></div>
              </dl>
            </div></div>
          </div>
          <!-- Actions live inside the card, like the liked feed: the decision on the right. -->
          <footer class="vacancy-actions">
            <div class="decision-dock">
              <button class="reject" aria-label="Отклонить вакансию" @click="reject()"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg><span>Отклонить</span><kbd aria-hidden="true">←</kbd></button>
              <button class="like" aria-label="Сохранить и открыть вакансию" @click="setStatus('liked', true)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.9-8.6a5.5 5.5 0 0 0-.1-7.8Z" /></svg><span>Сохранить</span><kbd aria-hidden="true">→</kbd></button>
            </div>
          </footer>
        </article>
      </div>
    </section>

    <div v-if="pendingReject" :key="pendingReject.vacancy.id" class="undo-toast" role="status">
      <p>Отклонено: <strong>{{ pendingReject.title }}</strong></p>
      <!-- In the liked list U sends a card to the queue, so undo is the button alone there. -->
      <button type="button" @click="undoReject">Вернуть <kbd v-if="view !== 'liked'">U</kbd></button>
      <span class="undo-timer" aria-hidden="true" :style="{ animationDuration: `${undoWindowMs}ms` }"></span>
    </div>
  </main>
</template>
