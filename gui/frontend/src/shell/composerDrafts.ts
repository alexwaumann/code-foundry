/**
 * Composer drafts in the window shell. The layout knows a draft by its id, label and params; its
 * text lives in the compose store like every composer's (stores/compose.ts), under its own key
 * (lib/compose DRAFT_KEY + id), so two drafts on one project never share it.
 *
 * - The first text the user types, or the first file attached, in a space's empty composer starts
 *   a draft: the text and attachments are copied to a new id's key and `composer.draft.start --tab
 *   --id --label` makes the tab that draft (the window chooses the id, so the text has its key
 *   before the daemon answers). Until the layout shows the tab's `draft` param, the tab reads the
 *   id from here (`pendingDraft`). A draft with no text is labelled by its first attachment's name.
 * - Later edits relabel it (`composer.draft.label`, at most every LABEL_MS, only when the label
 *   changed); deleting all its text and attachments clears it (`composer.draft.clear` after
 *   CLEAR_MS, if it is still empty): the tab is the space's empty composer again, or closes when
 *   there is one. Text
 *   typed while the clear is on its way is kept: once the layout shows the draft gone, a draft
 *   that is no longer empty starts again as a new draft on the same tab (or, its tab closed, goes
 *   to its target's composer), never dropped.
 * - The drafts' text is kept in localStorage (STORAGE_KEY) and put back at start, so a draft
 *   survives closing its tab and a reload. A draft the layout no longer lists (sent, discarded,
 *   cleared, from any window or the CLI) loses its text here too.
 * - The No project composer's text (HOME_KEY: a space with no pane shows it, EmptySpace, and so
 *   does a No project compose tab before its first key) is the text of the space the window shows,
 *   whether or not that space has panes: when the window shows another space it moves to the
 *   space's own key (SPACE_KEY), and back when the window shows that space again. So two spaces
 *   never share it, a pane opening in the space does not hide it, and it is kept across a reload
 *   like a draft's. Typed in a space with no pane it is not a listed draft (that would need the
 *   space's composer to become a tab while the user types); a key typed into a No project compose
 *   tab showing it makes it one, as any text typed there does.
 * - So is the text typed in a thread's own composer and not yet sent (its compose store key,
 *   lib/threadDraft threadDraftKey, plus each Ember Focus draft): put back at start, gone
 *   once sent (the send clears it) and dropped when the thread is archived or removed.
 *
 * The bodies of the quotes a kept text names (its `cf-cite://<id>` tokens, Draft.citations) are
 * kept with it, by citation id, and go back to the draft whose text names them: without its body
 * a quote's chip is a dead "Quote" and is left out of the message.
 *
 * So are a kept text's picks: its model, effort, permission, Work in, Branch from, project set, workspace and
 * primary, in a record beside the text (same kind, same id; DraftRecord, an object so the next thing a draft
 * keeps is a field of it). Only the picks the user made: one left at its default (null; the default
 * permission) is not stored and comes back null, so it keeps following the settings. A thread's composer has
 * none (its model, effort and permission are the thread's own, set on the thread), so nothing is kept for it.
 * Picks without text or an attachment are no draft and are not kept, as before. A pick put back that no longer
 * exists goes back to its default once its list is in, never before (settleRestored, with the
 * rules Edit uses, lib/setupDraft keptPlace, keptModel and keptBranches); one the user changed
 * meanwhile is left alone.
 *
 * So are a kept composer's attachments, every one of them, a chip in the text or not: each is
 * staged on the daemon as it is attached (stores/compose stageSoon), and the record beside the
 * text lists the staged ones (id, path, name, type, size, kind, pages; never the bytes). An
 * attachment-only draft is kept too: its text is "" and its record has them. At start they are
 * back from the record alone, so the chips name them and the draft sends at once; the bytes are
 * read back from the daemon once a composer shows the draft (stores/compose
 * loadDraftAttachments), and one the daemon no longer has leaves the draft with the notice. A
 * restart from inside the app saves the drafts after the attachments still being staged
 * (saveComposerDrafts, stores/beforeRestart), and so does the page going away.
 */
import { create } from "zustand";
import type { HeldAttachment } from "@/api/composer";
import { CITE_SCHEME, validRegion, type Citation } from "@/lib/citation";
import { DEFAULT_PERMISSION, DRAFT_KEY, HOME_KEY, SPACE_KEY, type ComposeTarget } from "@/lib/compose";
import { draftLabel } from "@/lib/draftLabel";
import { keptBranches, keptModel, keptPlace, parsePicks, type BranchList, type DraftPicks } from "@/lib/setupDraft";
import { draftThreadId, threadDraftKey } from "@/lib/threadDraft";
import { onBeforeRestart } from "@/stores/beforeRestart";
import { attachHeld, readHeld } from "@/stores/heldFiles";
import {
  attachmentRecords,
  clearDraft,
  draftSet,
  getDraft,
  isDraftEmpty,
  loadBranches,
  resetThreadDrafts,
  restoreAttachments,
  settleStaging,
  takeDraft,
  updateDraft,
  useComposeStore,
  type AttachmentRecord,
  type Draft,
} from "@/stores/compose";
import { applyLayout, useLayoutStore, type LayoutState } from "@/stores/layout";
import { useProjectsStore } from "@/stores/projects";
import { useSettingsStore } from "@/stores/settings";
import { useThreadsStore, type ThreadsData } from "@/stores/threads";
import { useWorkspacesStore } from "@/stores/workspaces";
import { runLayoutCommand } from "./commands";

/**
 * localStorage: `{ v: 1, texts: { [draftId]: text }, threads: { [threadKeySuffix]: text }, spaces: { [spaceId]: text },
 * cites: { [citationId]: Citation }, records: { texts | threads | spaces: { [id]: DraftRecord } } }`. `records` came
 * later: a document without it reads as no picks and no attachments, and an older window reading this one ignores
 * it. A text is "" only for a draft of attachments alone (its record has them); an older window drops it.
 */
export const STORAGE_KEY = "code-foundry.shellDrafts";
/** How often a draft's label may change while the user types. */
export const LABEL_MS = 500;
/** How long an emptied draft waits before it is cleared (typing again keeps it). */
export const CLEAR_MS = 600;
/** How long a restart waits for attachments still being staged before it saves the drafts. */
export const SAVE_WAIT_MS = 3000;

interface PendingState {
  /** Tab id → the draft id it is becoming (start sent, the layout not yet showing it). */
  byTab: Readonly<Record<string, string>>;
}

const usePendingStore = create<PendingState>()(() => ({ byTab: {} }));

/** The draft a compose tab is: its `draft` param, else the one being started for it. */
export function usePendingDraft(tabId: string): string {
  return usePendingStore((s) => s.byTab[tabId] ?? "");
}

function setPending(tabId: string, draft: string | null): void {
  usePendingStore.setState((s) => {
    const { [tabId]: _old, ...rest } = s.byTab;
    return { byTab: draft ? { ...rest, [tabId]: draft } : rest };
  });
}

function isPending(id: string): boolean {
  return Object.values(usePendingStore.getState().byTab).includes(id);
}

/** A draft's label: its text's (lib/draftLabel), else its first attachment's name. */
export function labelOf(d: Pick<Draft, "text" | "attachments">): string {
  return draftLabel(d.text) || draftLabel(d.attachments[0]?.name ?? "");
}

const B32 = "abcdefghijklmnopqrstuvwxyz234567";

/** A new draft id: "d-" and 8 base32 characters, as the daemon makes them. */
export function newDraftId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return `d-${Array.from(bytes, (b) => B32[b % 32] ?? "a").join("")}`;
}

/** Moves a compose store entry to another key as it is (its attachments' object URLs stay alive). */
function moveEntry(from: string, to: string): void {
  followRestored(from, to);
  useComposeStore.setState((s) => {
    const d = s.drafts[from];
    if (!d) return s;
    const { [from]: _moved, ...drafts } = s.drafts;
    return { drafts: { ...drafts, [to]: d } };
  });
}

const labelTimers = new Map<string, ReturnType<typeof setTimeout>>();
const clearTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** Drafts whose clear was sent and is not yet settled: id → the tab and the target key it came from. */
const clearing = new Map<string, { tabId: string; targetKey: string }>();
/** The label last sent per draft, so an unchanged one is not sent again. */
const sentLabels = new Map<string, string>();

/** The label the layout lists for a draft; undefined when no space lists it. */
function listedLabel(s: Pick<LayoutState, "spaces">, id: string): string | undefined {
  for (const sp of Object.values(s.spaces)) {
    const d = sp.drafts.find((x) => x.id === id);
    if (d) return d.label;
  }
  return undefined;
}

/**
 * Makes a compose tab a draft of the text under `fromKey`: the text gets the new draft's own key
 * at once, and `composer.draft.start` makes the tab that draft. Refused (the tab went, an older
 * daemon), the text goes to `fallbackKey` (by default where it came from).
 */
async function start(tabId: string, fromKey: string, fallbackKey = fromKey): Promise<void> {
  const id = newDraftId();
  // The text gets its own key first, and the tab reads it from there at once.
  if (fromKey.startsWith(DRAFT_KEY)) moveEntry(fromKey, DRAFT_KEY + id);
  else {
    followRestored(fromKey, DRAFT_KEY + id);
    useComposeStore.setState((s) => {
      const d = s.drafts[fromKey];
      return d ? { drafts: { ...s.drafts, [DRAFT_KEY + id]: d } } : s;
    });
  }
  setPending(tabId, id);
  const label = labelOf(getDraft(DRAFT_KEY + id));
  sentLabels.set(id, label);
  const res = await runLayoutCommand("composer.draft.start", { tab: tabId, id, ...(label ? { label } : {}) });
  if (res) {
    // The target's own entry was copied; it starts empty again for the next composer.
    if (!fromKey.startsWith(DRAFT_KEY))
      useComposeStore.setState((s) => {
        const { [fromKey]: _copied, ...drafts } = s.drafts;
        return { drafts };
      });
    return;
  }
  // Refused: the text goes back.
  moveEntry(DRAFT_KEY + id, fallbackKey);
  setPending(tabId, null);
  sentLabels.delete(id);
}

/**
 * Fills a space's empty composer in with the text and files that composer.open gave it (the
 * tab's `text` and `attachments` params), as if the user had typed and attached them: they get a
 * new draft's key and `composer.draft.start` makes the tab that draft, which drops the params. A
 * file is read back from the daemon, which staged it; one it no longer has is left out with the
 * notice. pick is where the draft starts, when composer.open named a checkout (worktreePick). Once
 * per tab: a tab already becoming a draft is left alone. Refused (another window made it a draft
 * first, or the tab went), the draft is that window's, and nothing is kept here.
 */
export async function fillComposer(tabId: string, text: string, files: readonly HeldAttachment[] = [], pick: Partial<Draft> = {}): Promise<void> {
  if (usePendingStore.getState().byTab[tabId]) return;
  const id = newDraftId();
  updateDraft(DRAFT_KEY + id, { ...pick, text });
  setPending(tabId, id);
  if (files.length > 0) {
    const notices = attachHeld(DRAFT_KEY + id, files, await readHeld(files));
    if (notices.length > 0) updateDraft(DRAFT_KEY + id, { notice: notices.join(" · ") });
  }
  const label = labelOf(getDraft(DRAFT_KEY + id));
  sentLabels.set(id, label);
  if (await runLayoutCommand("composer.draft.start", { tab: tabId, id, ...(label ? { label } : {}) })) return;
  clearDraft(DRAFT_KEY + id);
  setPending(tabId, null);
  sentLabels.delete(id);
}

/**
 * Takes composer.open's picks off an empty composer once the window has made them the composer's
 * (its `worktree`, `worktreeChosen` and `primary` params), as `composer.draft.start` takes them off a
 * draft: so that they are taken once, and a pick the user makes after them stays. The params
 * written are the tab's as the layout has them now (set_tab_params replaces them all).
 */
export async function dropPickParams(tabId: string): Promise<void> {
  const now = useLayoutStore.getState().tabs[tabId];
  if (!now || !("worktree" in now.params || "worktreeChosen" in now.params || "primary" in now.params)) return;
  const { worktree: _worktree, worktreeChosen: _chosen, primary: _primary, ...params } = now.params;
  try {
    await applyLayout({ op: "set_tab_params", tab: tabId, params });
  } catch {
    // The tab went meanwhile: nothing to take off.
  }
}

function relabel(id: string): void {
  clearTimeout(labelTimers.get(id));
  labelTimers.set(
    id,
    setTimeout(() => {
      labelTimers.delete(id);
      // Its start not answered yet: ask again later.
      if (listedLabel(useLayoutStore.getState(), id) === undefined) {
        if (isPending(id)) relabel(id);
        return;
      }
      const label = labelOf(getDraft(DRAFT_KEY + id));
      if (label === "" || label === sentLabels.get(id)) return;
      sentLabels.set(id, label);
      void runLayoutCommand("composer.draft.label", { draft: id, label });
    }, LABEL_MS),
  );
}

function scheduleClear(id: string, tabId: string, targetKey: string): void {
  clearTimeout(clearTimers.get(id));
  clearTimers.set(
    id,
    setTimeout(() => {
      clearTimers.delete(id);
      if (listedLabel(useLayoutStore.getState(), id) === undefined) {
        if (isPending(id)) scheduleClear(id, tabId, targetKey);
        return;
      }
      const d = useComposeStore.getState().drafts[DRAFT_KEY + id];
      // Typed into again, sent, or gone meanwhile: nothing to clear.
      if (!d || !isDraftEmpty(d) || d.phase !== "idle") return;
      clearing.set(id, { tabId, targetKey });
      void runLayoutCommand("composer.draft.clear", { draft: id }).then((res) => {
        // Refused: the draft stays as it is. Done: settled here unless the layout still lists it
        // (its event not in yet), and then when it no longer does (startComposerDrafts' prune).
        if (!res) clearing.delete(id);
        else if (listedLabel(useLayoutStore.getState(), id) === undefined) settleCleared(id);
      });
    }, CLEAR_MS),
  );
}

/**
 * A cleared draft the layout no longer lists. Still empty: its text goes. Typed into while the
 * clear was on its way: the text is a draft again, on the same tab when it is still open (the
 * space's empty composer now), else in its target's composer.
 */
function settleCleared(id: string): void {
  const from = clearing.get(id);
  if (!from) return;
  clearing.delete(id);
  const key = DRAFT_KEY + id;
  const d = useComposeStore.getState().drafts[key];
  if (!d || isDraftEmpty(d)) {
    clearDraft(key);
    return;
  }
  const tab = useLayoutStore.getState().tabs[from.tabId];
  if (tab?.kind === "compose" && !tab.params.draft && !usePendingStore.getState().byTab[from.tabId]) {
    void start(from.tabId, key, from.targetKey);
    return;
  }
  if (isDraftEmpty(getDraft(from.targetKey))) moveEntry(key, from.targetKey);
  else {
    updateDraft(from.targetKey, { text: `${getDraft(from.targetKey).text}\n\n${d.text}` });
    clearDraft(key);
  }
}

/**
 * The user changed a compose tab's text (Composer's onTextChange). `draft` is the tab's draft
 * ("" for the empty composer) and `targetKey` the compose store key of what it starts from.
 */
export function composerTextChanged(tabId: string, draft: string, targetKey: string): void {
  if (!draft) {
    const d = getDraft(targetKey);
    if (!isDraftEmpty(d) && d.phase === "idle" && !usePendingStore.getState().byTab[tabId]) void start(tabId, targetKey);
    return;
  }
  const d = getDraft(DRAFT_KEY + draft);
  if (isDraftEmpty(d)) {
    clearTimeout(labelTimers.get(draft));
    scheduleClear(draft, tabId, targetKey);
    return;
  }
  clearTimeout(clearTimers.get(draft));
  relabel(draft);
}

/** The space whose No project text HOME_KEY holds now: the one the window shows ("" before the layout is in). */
let homeSpace = "";

/**
 * The window now shows space `now`: the text of the space it showed goes to that space's key, and
 * the one it shows gets its own back. A send on its way is left where it is.
 */
function followSpace(now: string): void {
  if (now === homeSpace) return;
  const home = useComposeStore.getState().drafts[HOME_KEY];
  if (homeSpace && home?.phase === "idle") moveEntry(HOME_KEY, SPACE_KEY + homeSpace);
  homeSpace = now;
  const own = useComposeStore.getState().drafts[SPACE_KEY + now];
  const cur = useComposeStore.getState().drafts[HOME_KEY];
  if (now && own && (!cur || (cur.phase === "idle" && isDraftEmpty(cur)))) moveEntry(SPACE_KEY + now, HOME_KEY);
}

/**
 * The unsent drafts of threads archived while the list was watched, by thread id, their
 * attachments' object URLs alive: the put-away toast's Undo puts one back (restoreArchivedDraft).
 * Memory only, and only the last PARK_MAX; nothing else brings one back (archiving drops the
 * text).
 */
const parked = new Map<string, Draft>();
/** How many archived threads' drafts are parked at most; the oldest goes first. */
export const PARK_MAX = 20;

function revokeDraft(d: Pick<Draft, "attachments">): void {
  for (const a of d.attachments) if (a.url) URL.revokeObjectURL(a.url);
}

function unpark(id: string): void {
  const d = parked.get(id);
  if (!d) return;
  parked.delete(id);
  revokeDraft(d);
}

function park(id: string, d: Draft | null): void {
  unpark(id);
  if (!d) return;
  parked.set(id, d);
  for (const old of parked.keys()) {
    if (parked.size <= PARK_MAX) break;
    unpark(old);
  }
}

/**
 * Puts back the draft thread id had when it was archived (the put-away toast's Undo), unless
 * something was typed into its composer since: then that stays and the old one goes. Once.
 */
export function restoreArchivedDraft(id: string): void {
  const d = parked.get(id);
  if (!d) return;
  parked.delete(id);
  const key = threadDraftKey(id);
  const cur = useComposeStore.getState().drafts[key];
  if (cur && !isDraftEmpty(cur)) {
    revokeDraft(d);
    return;
  }
  updateDraft(key, d);
}

function clearParked(): void {
  for (const id of [...parked.keys()]) unpark(id);
}

/** Forgets what is in flight: drafts being started, waiting labels and clears (tests). */
export function resetComposerDrafts(): void {
  homeSpace = "";
  clearParked();
  for (const t of [...labelTimers.values(), ...clearTimers.values()]) clearTimeout(t);
  labelTimers.clear();
  clearTimers.clear();
  clearing.clear();
  sentLabels.clear();
  restored.clear();
  usePendingStore.setState({ byTab: {} });
}

/** The kinds of kept text, as the stored document names their maps. */
type Kind = "texts" | "threads" | "spaces";
const KINDS: readonly Kind[] = ["texts", "threads", "spaces"];

/** The picks a draft made: each one not at its default. */
export type StoredPicks = { [K in keyof DraftPicks]?: NonNullable<DraftPicks[K]> };

/**
 * What is kept beside a text, under the same kind and id. An object, so the next thing a draft
 * keeps is one more field here rather than another format.
 */
export interface DraftRecord {
  picks?: StoredPicks;
  /** Its attachments that are staged, every one (a chip in the text or not), in order. */
  attachments?: AttachmentRecord[];
}

/**
 * What is stored: the drafts' text by draft id, the threads' unsent text by thread id, each
 * space's No project text by space id, the bodies of the quotes those texts name by citation id,
 * and each text's record (its picks) by the same kind and id.
 */
export interface StoredTexts {
  texts: Record<string, string>;
  threads: Record<string, string>;
  spaces: Record<string, string>;
  cites: Record<string, Citation>;
  records: Record<Kind, Record<string, DraftRecord>>;
}

const PICK_KEYS = ["model", "effort", "permission", "worktree", "base", "projects", "workspace", "primary"] as const satisfies readonly (keyof DraftPicks)[];

/** The picks of a draft that are not the default (null, or the default permission). */
function picksOf(d: { readonly [K in keyof DraftPicks]: DraftPicks[K] }): StoredPicks {
  const out: StoredPicks = {};
  for (const k of PICK_KEYS) {
    const v = d[k];
    if (v === null || (k === "permission" && v === DEFAULT_PERMISSION)) continue;
    Object.assign(out, { [k]: v });
  }
  return out;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** The characters a chip's attachment id may have (lib/prompt's tag pattern). */
const ATTACHMENT_ID = /^[A-Za-z0-9_-]+$/;

/** A record's attachments, the well-formed ones only, each id once. */
function attachmentsOf(v: unknown): AttachmentRecord[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  return v.flatMap((raw: unknown): AttachmentRecord[] => {
    if (!isObject(raw)) return [];
    const { id, path, name, type, size, kind, pages } = raw;
    if (typeof id !== "string" || !ATTACHMENT_ID.test(id) || seen.has(id)) return [];
    if (typeof path !== "string" || path === "" || typeof name !== "string" || typeof type !== "string") return [];
    if (typeof size !== "number" || !Number.isFinite(size) || size < 0 || (kind !== "image" && kind !== "pdf")) return [];
    if (pages !== null && !(typeof pages === "number" && Number.isInteger(pages) && pages > 0)) return [];
    seen.add(id);
    return [{ id, path, name, type, size, kind, pages }];
  });
}

/** The stored records of the texts there are; a pick or an attachment that makes no sense is left out, and a record left with nothing goes. */
function recordsOf(v: unknown, texts: Pick<StoredTexts, Kind>): StoredTexts["records"] {
  const out: StoredTexts["records"] = { texts: {}, threads: {}, spaces: {} };
  const m = isObject(v) ? v : {};
  for (const kind of KINDS) {
    const byId = m[kind];
    if (!isObject(byId)) continue;
    for (const [id, raw] of Object.entries(byId)) {
      if (!(id in texts[kind]) || !isObject(raw)) continue;
      const picks = isObject(raw.picks) ? picksOf(parsePicks(raw.picks)) : {};
      const rec = recordOf(picks, attachmentsOf(raw.attachments));
      if (rec) out[kind][id] = rec;
    }
  }
  return out;
}

/** A record of these picks and attachments; null when it would hold nothing. */
function recordOf(picks: StoredPicks, attachments: AttachmentRecord[]): DraftRecord | null {
  const rec: DraftRecord = {};
  if (Object.keys(picks).length > 0) rec.picks = picks;
  if (attachments.length > 0) rec.attachments = attachments;
  return rec.picks || rec.attachments ? rec : null;
}

const CITE_STRINGS = ["threadId", "itemId", "text", "comment", "prefix", "suffix"] as const;

/** The stored quote bodies, the well-formed ones only, each under its own id. */
function citesOf(v: unknown): Record<string, Citation> {
  const m = typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
  const out: Record<string, Citation> = {};
  for (const [id, raw] of Object.entries(m)) {
    if (typeof raw !== "object" || raw === null) continue;
    const c = raw as Record<string, unknown>;
    if (CITE_STRINGS.some((k) => typeof c[k] !== "string") || typeof c.start !== "number" || typeof c.end !== "number") continue;
    if (c.region !== undefined && !validRegion(c.region)) continue;
    out[id] = { ...(c as unknown as Citation), id };
  }
  return out;
}

/** Whether a text has the token of a citation id. */
function names(text: string, id: string): boolean {
  return text.includes(`${CITE_SCHEME}${id})`);
}

/** The stored quote bodies a text names. */
function citesFor(text: string, cites: Record<string, Citation>): Record<string, Citation> {
  return Object.fromEntries(Object.entries(cites).filter(([id]) => names(text, id)));
}

/** One map of the stored document, its strings only. */
function textsOf(v: unknown): Record<string, string> {
  const m = typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
  return Object.fromEntries(Object.entries(m).filter((e): e is [string, string] => typeof e[1] === "string"));
}

/** The stored text; empty maps when there is none or it cannot be read. */
export function readStored(): StoredTexts {
  try {
    const v = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as { texts?: unknown; threads?: unknown; spaces?: unknown; cites?: unknown; records?: unknown } | null;
    const all = { texts: textsOf(v?.texts), threads: textsOf(v?.threads), spaces: textsOf(v?.spaces) };
    const recs = recordsOf(v?.records, all);
    // An empty text is kept only for its record's attachments (a draft of attachments alone), with its record.
    const kept = (kind: Kind) => Object.fromEntries(Object.entries(all[kind]).filter(([id, text]) => text !== "" || recs[kind][id]?.attachments));
    const texts = { texts: kept("texts"), threads: kept("threads"), spaces: kept("spaces") };
    const records = recordsOf(v?.records, texts);
    return { ...texts, cites: citesOf(v?.cites), records };
  } catch {
    return { texts: {}, threads: {}, spaces: {}, cites: {}, records: { texts: {}, threads: {}, spaces: {} } };
  }
}

/** The drafts' text as stored; {} when there is none or it cannot be read. */
export function readStoredTexts(): Record<string, string> {
  return readStored().texts;
}

function writeStored(s: StoredTexts): void {
  try {
    // No text, so no quote either: cites only ever holds what a kept text names.
    if (Object.keys(s.texts).length === 0 && Object.keys(s.threads).length === 0 && Object.keys(s.spaces).length === 0) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify({ v: 1, texts: s.texts, threads: s.threads, spaces: s.spaces, cites: s.cites, records: s.records }));
  } catch {
    // Storage blocked or full: the drafts stay for this session.
  }
}

const THREAD_KEY = threadDraftKey("");

/** Where a compose store key's text is stored: its kind and id; null for a text that is not kept. */
function storedAt(key: string, d: Draft): [Kind, string] | null {
  if (key.startsWith(DRAFT_KEY)) return ["texts", key.slice(DRAFT_KEY.length)];
  if (key.startsWith(THREAD_KEY)) return ["threads", key.slice(THREAD_KEY.length)];
  if (key.startsWith(SPACE_KEY)) return ["spaces", key.slice(SPACE_KEY.length)];
  if (key === HOME_KEY && homeSpace && d.phase === "idle") return ["spaces", homeSpace];
  return null;
}

/**
 * The drafts', the threads' and the spaces' No project text in the compose store: by id, empty
 * ones left out; with the bodies of the quotes each kept text names (a token copied from another
 * composer names a body that composer's draft has), and the picks and the staged attachments of
 * each one. A draft of attachments alone is kept once one of them is staged.
 */
function storedTexts(): StoredTexts {
  const out: StoredTexts = { texts: {}, threads: {}, spaces: {}, cites: {}, records: { texts: {}, threads: {}, spaces: {} } };
  const drafts = Object.entries(useComposeStore.getState().drafts);
  const bodies = drafts.flatMap(([, d]) => Object.values(d.citations));
  for (const [key, d] of drafts) {
    if (isDraftEmpty(d)) continue;
    const at = storedAt(key, d);
    if (!at) continue;
    const attachments = attachmentRecords(d.attachments);
    if (d.text.trim() === "" && attachments.length === 0) continue;
    const [kind, id] = at;
    out[kind][id] = d.text;
    // The record goes with the text that is kept (a space's own key and HOME_KEY can both hold one).
    const rec = recordOf(picksOf(d), attachments);
    const { [id]: _was, ...others } = out.records[kind];
    out.records[kind] = rec ? { ...others, [id]: rec } : others;
    if (!d.text.includes(CITE_SCHEME)) continue;
    for (const c of bodies) if (names(d.text, c.id)) out.cites[c.id] ??= c;
  }
  return out;
}

/** A text put back with picks, until each has been checked against what exists now. */
interface Restored {
  /** The picks as put back: one the draft no longer has the user changed, and it is theirs. */
  picks: StoredPicks;
  /** The place picks checked (keptPlace), once the projects and workspaces are in. */
  place: boolean;
  /** The model checked (keptModel), once the models offered are in. */
  model: boolean;
  /** The branch picks: to check, their branches being listed, checked. */
  branches: "todo" | "loading" | "done";
}

/** By compose store key (moving with the text: a space's text to HOME_KEY and back, a text that becomes a draft). */
const restored = new Map<string, Restored>();
let settling = false;

function followRestored(from: string, to: string): void {
  const r = restored.get(from);
  if (!r) return;
  restored.delete(from);
  restored.set(to, r);
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * What a kept text's composer starts from: a draft's, its listed params (null while it is not
 * listed); No project for a space's text; null for a thread's.
 */
function targetOfKey(key: string, layout: Pick<LayoutState, "spaces">): ComposeTarget | null {
  if (key === HOME_KEY || key.startsWith(SPACE_KEY)) return { kind: "home" };
  if (!key.startsWith(DRAFT_KEY)) return null;
  const id = key.slice(DRAFT_KEY.length);
  for (const sp of Object.values(layout.spaces)) {
    const p = sp.drafts.find((x) => x.id === id)?.params;
    if (!p) continue;
    if (p.like) return { kind: "like", threadId: p.like };
    if (p.workspace) return { kind: "workspace", workspaceId: p.workspace };
    return p.project ? { kind: "project", projectId: p.project } : { kind: "home" };
  }
  return null;
}

/**
 * Checks the picks put back against what exists now, each once its list is in (not before: a
 * project not loaded yet is not a project removed). A pick that is gone goes back to its default;
 * a pick the user changed since is left alone. Branches are listed (git.branch.list) only for a text whose
 * Branch from or Work in branch was put back.
 */
function settleRestored(): void {
  if (settling || restored.size === 0) return;
  settling = true;
  try {
    const projects = useProjectsStore.getState();
    const workspaces = useWorkspacesStore.getState();
    const { modelChoices: offered, modelReplaced } = useSettingsStore.getState();
    for (const [key, r] of [...restored]) {
      const d = useComposeStore.getState().drafts[key];
      if (!d) {
        restored.delete(key);
        continue;
      }
      const patch: Partial<Draft> = {};
      const still = (k: keyof DraftPicks) => r.picks[k] !== undefined && same(d[k], r.picks[k]);
      const take = (kept: Partial<DraftPicks>) => {
        for (const k of PICK_KEYS) {
          const v = kept[k];
          if (v !== undefined && still(k) && !same(v, d[k])) Object.assign(patch, { [k]: v });
        }
      };
      if (!r.place && projects.loaded && workspaces.loaded) {
        r.place = true;
        take(keptPlace(d, { projects: projects.byId, workspaces: workspaces.byId }));
      }
      if (!r.model && offered) {
        r.model = true;
        take({ model: keptModel(d.model, offered, modelReplaced) });
      }
      const now = { ...d, ...patch };
      if (r.place && r.branches !== "done") {
        const wants = (still("base") && now.base !== null) || (still("worktree") && now.worktree?.kind === "branch");
        const target = wants ? targetOfKey(key, useLayoutStore.getState()) : null;
        // Only a project's or a workspace's composer makes worktrees; a draft not listed yet waits.
        if (!wants || (target && target.kind !== "project" && target.kind !== "workspace")) r.branches = "done";
        else if (target) {
          const gitIds = draftSet(target, now).projectIds.filter((id) => projects.byId[id]?.git === true);
          const refs = useComposeStore.getState().refs;
          if (gitIds.every((id) => refs[id]?.status === "ready" || refs[id]?.status === "error")) {
            r.branches = "done";
            take(keptBranches(now, gitIds.map((id): BranchList => (refs[id]?.status === "ready" ? (refs[id] ?? null) : null))));
          } else if (r.branches === "todo") {
            r.branches = "loading";
            void loadBranches(gitIds.filter((id) => !refs[id]));
          }
        }
      }
      if (Object.keys(patch).length > 0) updateDraft(key, patch);
      if (r.place && r.model && r.branches === "done") restored.delete(key);
    }
  } finally {
    settling = false;
  }
}

/** Writes the stored document now (startComposerDrafts sets it while it runs). */
let saveNow: (() => void) | null = null;

/** A change to the drafts waits for its write, the moment after a key (startComposerDrafts). */
let unwritten = false;
const unwrittenListeners = new Set<() => void>();

function setUnwritten(now: boolean): void {
  if (now === unwritten) return;
  unwritten = now;
  for (const fn of unwrittenListeners) fn();
}

/**
 * Whether a change to the drafts is not written yet. A quit does not run pagehide, so while one
 * is not, the window has a quit ask it first and writes it then (stores/quitFirst.ts).
 */
export function draftsUnwritten(): boolean {
  return unwritten;
}

/** Calls fn when draftsUnwritten changes; returns the stop. */
export function onDraftsUnwritten(fn: () => void): () => void {
  unwrittenListeners.add(fn);
  return () => {
    unwrittenListeners.delete(fn);
  };
}

/**
 * Saves the drafts now, after the attachments still being staged (at most `waitMs`): a restart
 * from inside the app runs this first (stores/beforeRestart), so a file pasted just before it is
 * kept. Nothing while the drafts are not kept here (startComposerDrafts not running).
 */
export async function saveComposerDrafts(waitMs = SAVE_WAIT_MS): Promise<void> {
  if (!saveNow) return;
  await settleStaging(waitMs);
  // Still running: stopped meanwhile, the stop wrote it.
  writeIfRunning();
}

function writeIfRunning(): void {
  saveNow?.();
}

/** Clear a resident's main and Focus drafts before a reload can restore them.
 * The board may arrive before the shell has read the stored document. In that
 * case keep every unrelated record and every quote still named elsewhere. */
export function forgetThreadDrafts(threadId: string): void {
  unpark(threadId);
  resetThreadDrafts(threadId);
  if (saveNow) {
    saveNow();
    return;
  }
  const stored = readStored();
  const removed: string[] = [];
  for (const [id, text] of Object.entries(stored.threads)) {
    if (draftThreadId(threadDraftKey(id)) !== threadId) continue;
    removed.push(text);
    Reflect.deleteProperty(stored.threads, id);
    Reflect.deleteProperty(stored.records.threads, id);
  }
  if (!removed.length) return;
  const kept = KINDS.flatMap((k) => Object.values(stored[k]));
  for (const id of Object.keys(stored.cites)) {
    if (removed.some((t) => names(t, id)) && !kept.some((t) => names(t, id))) Reflect.deleteProperty(stored.cites, id);
  }
  writeStored(stored);
}

/** The draft ids the layout lists in any space. */
function listedIds(s: Pick<LayoutState, "spaces">): Set<string> {
  return new Set(Object.values(s.spaces).flatMap((sp) => sp.drafts.map((d) => d.id)));
}

/**
 * Puts the stored text back, then keeps it stored as it changes and drops a draft's text once the
 * layout no longer lists it (and it is not being started), and a thread's once the thread is
 * archived or gone. Returns the stop.
 */
export function startComposerDrafts(): () => void {
  homeSpace = "";
  restored.clear();
  clearParked();
  const stored = readStored();
  const restore = (key: string, kept: string, rec: DraftRecord | undefined) => {
    if (useComposeStore.getState().drafts[key]) return;
    const picks = rec?.picks ?? {};
    // The attachments from their records: the chips name them at once, the bytes come later.
    const { attachments, text } = restoreAttachments(rec?.attachments ?? [], kept);
    updateDraft(key, { text, citations: citesFor(text, stored.cites), ...picks, ...(attachments.length > 0 ? { attachments } : {}) });
    if (Object.keys(picks).length === 0) return;
    const place = picks.worktree !== undefined || picks.base !== undefined || picks.projects !== undefined || picks.workspace !== undefined || picks.primary !== undefined;
    restored.set(key, { picks, place: !place, model: picks.model === undefined, branches: "todo" });
  };
  for (const [id, text] of Object.entries(stored.texts)) restore(DRAFT_KEY + id, text, stored.records.texts[id]);
  for (const [id, text] of Object.entries(stored.threads)) restore(threadDraftKey(id), text, stored.records.threads[id]);
  for (const [id, text] of Object.entries(stored.spaces)) restore(SPACE_KEY + id, text, stored.records.spaces[id]);
  let last = JSON.stringify(storedTexts());
  let timer: ReturnType<typeof setTimeout> | undefined;
  const write = () => {
    clearTimeout(timer);
    setUnwritten(false);
    const now = storedTexts();
    const json = JSON.stringify(now);
    if (json === last) return;
    last = json;
    writeStored(now);
  };
  const persist = () => {
    clearTimeout(timer);
    timer = setTimeout(write, 250);
    setUnwritten(true);
  };
  saveNow = write;
  // A restart from inside the app saves first, after the attachments being staged; a window reloading saves what it has.
  // A quit runs no pagehide: while a write waits, it asks the window first, which writes it then (draftsUnwritten).
  const stopRestart = onBeforeRestart(() => saveComposerDrafts());
  window.addEventListener("pagehide", write);
  // A thread removed, or archived while the list is watched, takes its unsent text with it (once
  // the list is in: before, every thread is unknown). Archiving is the change, not the state: an
  // archived thread opened and typed into keeps its text (sending it unarchives the thread). An
  // archived thread's draft is parked for the put-away toast's Undo (restoreArchivedDraft).
  let lastById: ThreadsData["byId"] | null = null;
  const pruneThreads = (s: Pick<ThreadsData, "byId"> & { loaded: boolean }) => {
    if (!s.loaded) return;
    const was = lastById;
    lastById = s.byId;
    for (const id of [...parked.keys()]) if (!s.byId[id]) unpark(id);
    for (const [id, t] of Object.entries(s.byId)) {
      if (t.archivedAtMs === null || was?.[id]?.archivedAtMs !== null) continue;
      const d = takeDraft(threadDraftKey(id));
      park(id, d && !isDraftEmpty(d) ? d : null);
    }
    for (const key of Object.keys(useComposeStore.getState().drafts)) {
      const id = draftThreadId(key);
      if (id !== null && !s.byId[id]) clearDraft(key);
    }
  };
  const prune = (s: LayoutState) => {
    if (!s.loaded) return;
    followSpace(s.currentSpaceId);
    // A removed space's text goes with it.
    for (const key of Object.keys(useComposeStore.getState().drafts)) {
      if (key.startsWith(SPACE_KEY) && !(key.slice(SPACE_KEY.length) in s.spaces)) clearDraft(key);
    }
    const listed = listedIds(s);
    // A clear the layout now shows done: settled before anything unlisted is dropped.
    for (const id of [...clearing.keys()]) if (!listed.has(id)) settleCleared(id);
    const pending = new Set(Object.values(usePendingStore.getState().byTab));
    for (const key of Object.keys(useComposeStore.getState().drafts)) {
      const id = key.startsWith(DRAFT_KEY) ? key.slice(DRAFT_KEY.length) : "";
      if (id && !listed.has(id) && !pending.has(id) && !clearing.has(id)) clearDraft(key);
    }
    // A tab the layout now shows as its draft needs no pending id.
    for (const [tabId, id] of Object.entries(usePendingStore.getState().byTab)) {
      if (s.tabs[tabId]?.params.draft === id || !s.tabs[tabId]) setPending(tabId, null);
    }
    for (const id of sentLabels.keys()) {
      const label = listedLabel(s, id);
      if (label === undefined && !pending.has(id)) sentLabels.delete(id);
    }
  };
  prune(useLayoutStore.getState());
  pruneThreads(useThreadsStore.getState());
  settleRestored();
  const settle = () => {
    settleRestored();
  };
  const stopCompose = useComposeStore.subscribe(() => {
    persist();
    settleRestored();
  });
  const stopLayout = useLayoutStore.subscribe((s) => {
    prune(s);
    settleRestored();
  });
  const stopThreads = useThreadsStore.subscribe(pruneThreads);
  const stopLists = [useProjectsStore.subscribe(settle), useWorkspacesStore.subscribe(settle), useSettingsStore.subscribe(settle)];
  return () => {
    stopCompose();
    stopLayout();
    stopThreads();
    for (const s of stopLists) s();
    stopRestart();
    window.removeEventListener("pagehide", write);
    if (saveNow === write) saveNow = null;
    clearTimeout(timer);
    setUnwritten(false);
    // The last change is written, not lost to the timer.
    writeStored(storedTexts());
  };
}
