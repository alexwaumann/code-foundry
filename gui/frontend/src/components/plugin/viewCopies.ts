/**
 * What the window's own views kept in localStorage, copied once into the preferences of the
 * built-in that took the view's place, so that a user's habits outlast the switch: the merge
 * method a repository merges with, the reviewers asked last, and the like.
 *
 * One row for each old key. A row runs once, when its built-in first draws: it adds what the
 * plugin does not have yet and never overwrites a value of the plugin's own, it fills at most half
 * of what the surface may share (ROOM), it leaves the old key where it is (going back to 0.29.0
 * finds it), it skips quietly what it cannot read, and it counts as done only once the daemon has
 * stored what it added.
 *
 * To be deleted after the first releases of 1.x: by then everyone who updated has drawn each
 * built-in at least once.
 */
import { finite, isRecord, persistedRecord, recordOf } from "@/stores/persisted";
import { changeShared, SHARED_MAX_BYTES, sharedBytes, sharedValuesOf, surfaceOf } from "./sharedPreferences";

export interface ViewCopy {
  /** The localStorage key that the window's view kept the value under. */
  from: string;
  /** The built-in that takes it: "<package>/<surface>". */
  to: string;
  /**
   * The old value, parsed, as the shared preferences it becomes (useSharedPreference's names).
   * A view's own preferences are for one target each, so a value of the whole window goes to the
   * values that the surface's pages share. What it cannot read it leaves out.
   */
  shared: (old: unknown) => Record<string, unknown>;
}

const METHODS = ["merge", "squash", "rebase"] as const;

/** A persisted store's { state, version } (zustand's persist): its state, as stores/persisted.ts reads one. */
const stateOf = (old: unknown): Record<string, unknown> => persistedRecord(persistedRecord(old).state);

/** A persisted store's { state: { bySlug }, version }. */
const bySlugOf = (old: unknown): unknown => stateOf(old).bySlug;

/**
 * The kinds with a look of their own of the window's former File view, as the File Viewer's kinds that remember Source for them (plugins/bundled/file-viewer/src/kinds): terminal
 * output is two kinds there, one by its name and one by what it holds.
 */
const SOURCE_KINDS: Readonly<Record<string, readonly string[]>> = {
  markdown: ["markdown"], svg: ["svg"], json: ["json"], jsonl: ["jsonl"], log: ["log"], ansi: ["output", "terminal"],
  csv: ["table"], mermaid: ["mermaid"], patch: ["patch"],
};

/** The media player's speeds, which the File Viewer has too (plugins/bundled/file-viewer/src/media.ts). */
const RATES = [0.5, 1, 1.25, 1.5, 2];

/**
 * What a copy may fill of a surface's shared values, with what is there: half, so that the
 * plugin's own writes after it still fit (a full record refuses every one of them).
 */
const ROOM = SHARED_MAX_BYTES / 2;

/** The rows, in the order they run: what is small and asked for most first, as it gets the room first. */
export const viewCopies: readonly ViewCopy[] = [
  {
    // The app's own view kept { bySlug: { "<owner>/<name>": "squash" } }, lower-case slugs.
    from: "code-foundry.mergeMethods",
    to: "pull-requests/detail",
    shared: (old) => {
      const bySlug = recordOf(bySlugOf(old), (m) => METHODS.find((known) => known === m));
      return Object.fromEntries(Object.entries(bySlug).map(([slug, m]) => ["method:" + slug.toLowerCase(), m]));
    },
  },
  {
    // The app's own view kept { bySlug: { "<owner>/<name>": [{ login, name, avatarUrl, kind }] } },
    // newest first. The plugin keeps { login, kind, name? }, eight at most.
    from: "code-foundry.reviewerRecents",
    to: "pull-requests/detail",
    shared: (old) => {
      const bySlug = recordOf(bySlugOf(old), (list) => {
        const reviewers = (Array.isArray(list) ? list : []).flatMap((r: unknown) =>
          isRecord(r) && typeof r.login === "string" && r.login && (r.kind === "user" || r.kind === "team")
            ? [{ login: r.login, kind: r.kind, ...(typeof r.name === "string" && r.name && { name: r.name }) }]
            : []);
        return reviewers.length > 0 ? reviewers.slice(0, 8) : undefined;
      });
      return Object.fromEntries(Object.entries(bySlug).map(([slug, list]) => ["reviewers:" + slug.toLowerCase(), list]));
    },
  },
  {
    // The former File view's settings: { state: { wrap, diffStyle, preview: { "<kind>": "<mode>" } } }. The plugin
    // keeps wrap, a patch's split, and true for each kind of its own that opens in its source.
    from: "code-foundry.codeView",
    to: "file-viewer/file",
    shared: (old) => {
      const state = stateOf(old);
      const sources = Object.keys(recordOf(state.preview, (mode) => (mode === "source" ? true : undefined))).flatMap((kind) => SOURCE_KINDS[kind] ?? []);
      return {
        ...(typeof state.wrap === "boolean" && { wrap: state.wrap }),
        ...((state.diffStyle === "split" || state.diffStyle === "unified") && { split: state.diffStyle === "split" }),
        ...(sources.length > 0 && { source: Object.fromEntries(sources.map((kind) => [kind, true])) }),
      };
    },
  },
  {
    // The former File view's player: { state: { volume, muted, rate } }, which the plugin keeps as playback.
    from: "code-foundry.mediaPlayer",
    to: "file-viewer/file",
    shared: (old) => {
      const state = stateOf(old);
      const volume = finite(state.volume);
      const playback = {
        ...(volume !== undefined && volume >= 0 && volume <= 1 && { volume }),
        ...(typeof state.muted === "boolean" && { muted: state.muted }),
        ...(RATES.includes(finite(state.rate) ?? NaN) && { rate: state.rate }),
      };
      return Object.keys(playback).length > 0 ? { playback } : {};
    },
  },
];

/** Where the rows that are done are listed, by rowKey. */
export const DONE_KEY = "code-foundry.viewCopies";

const rowKey = (row: ViewCopy) => row.from + " > " + row.to;

function done(): string[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(DONE_KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((k): k is string => typeof k === "string") : [];
  } catch {
    return [];
  }
}

function markDone(row: ViewCopy): void {
  try {
    const list = done();
    if (!list.includes(rowKey(row))) localStorage.setItem(DONE_KEY, JSON.stringify([...list, rowKey(row)]));
  } catch {
    // localStorage is full: the row runs again at the next draw, and adds nothing the plugin has by then.
  }
}

/** The rows on their way to the daemon: a second page of the surface does not copy them again. */
const running = new Set<string>();

/**
 * Copies the rows for the surface of `instance` that are not done, once the page's preferences
 * are read (pageState.loadPreferences): `id` is its binding, which the daemon stores them for.
 * `rows` is for tests.
 */
export async function copyViewPreferences(instance: string, id: string, rows: readonly ViewCopy[] = viewCopies): Promise<void> {
  const surface = surfaceOf(instance);
  const finished = done();
  for (const row of rows) {
    const key = rowKey(row);
    if (row.to !== surface || finished.includes(key) || running.has(key)) continue;
    let values: Record<string, unknown>;
    try {
      const text = localStorage.getItem(row.from);
      values = text === null ? {} : row.shared(JSON.parse(text));
    } catch {
      values = {};
    }
    // What the plugin has stays; what would take the values past ROOM together is left out.
    const have = sharedValuesOf(instance);
    const patch: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(values)) {
      if (Object.hasOwn(have, name) || sharedBytes({ ...have, ...patch, [name]: value }) > ROOM) continue;
      patch[name] = value;
    }
    if (Object.keys(patch).length === 0) {
      markDone(row);
      continue;
    }
    running.add(key);
    try {
      const saved = await changeShared(instance, id, patch);
      if (saved.ok) markDone(row);
    } finally {
      running.delete(key);
    }
  }
}
