import { useMemo, useSyncExternalStore } from "react";
import { listPace } from "@/lib/pace";
import { ask, Cancelled, useInstance } from "./ask";
import { bytes, client } from "./client";
import type { DiffFile, LineSide } from "./Diff";
import { Failure } from "./fileParts";
import type { ComparedFile, Differences, DiffSource, PageErrorCode } from "./operations";

/** What to compare: a checkout's, for "diff.get". */
export interface ComparisonTarget {
  /** The project's id, as "project.list" gives it. */
  project: string;
  /** The checkout's path, as "worktree.list" gives it. */
  worktree: string;
  /** The old side. {kind: "merge-base"} if left out. */
  base?: DiffSource;
  /** The new side. {kind: "working-tree"} if left out. */
  head?: DiffSource;
  /** Only these files and folders, relative to the checkout. */
  paths?: readonly string[];
}

/** A file that differs, with its contents once `Diff` has shown it. */
export type ComparisonFile = ComparedFile & DiffFile;

export interface CheckoutComparison extends Omit<Differences, "items" | "next" | "patch"> {
  /** The files, in the order of "diff.get", each ready for `Diff`. One that did not change is the same object as before. */
  items: ComparisonFile[];
  /** A long list comes in parts, and the files after these are still being read. */
  more: boolean;
}

export interface ComparisonState {
  /** Until the first answer. */
  loading: boolean;
  /** The last one that was read stays while the checkout is compared again, and when that fails. */
  data?: CheckoutComparison;
  /** Why it could not be compared. Show it: without `data` it is not known whether anything changed. */
  error?: string;
  code?: PageErrorCode;
  /** Compares again now, and reads the files again that could not be read. No change needs it. */
  reload: () => void;
}

interface Side {
  path: string;
  etag: string;
  text: string | null;
  binary: boolean;
  truncated: boolean;
}

/** A file of the list and what was read of it. */
interface Held {
  compared: ComparedFile;
  file: ComparisonFile;
  /** As they were last read, which can be at an earlier etag. */
  base?: Side;
  head?: Side;
  reading: boolean;
  /** What was asked for did not come: the next list gives the file another `load`. */
  again: boolean;
}

const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
/** A side as "diff.get" and "diff.file" name it. A ref that has the name of a side's word is the commit it names (~0). */
function sideName(source: DiffSource): string {
  switch (source.kind) {
    case "working-tree": return "working";
    case "index": return "staged";
    case "merge-base": case "empty": return source.kind;
    default: {
      const ref = source.ref ?? "";
      return /^(?:working|staged|merge-base|empty)$/.test(ref) ? `${ref}~0` : ref;
    }
  }
}

/** The side can never be another one, so nothing needs to be watched for it. */
const isFixed = (source: DiffSource | undefined) => source?.kind === "empty" || (source?.kind === "ref" && COMMIT.test(source.ref ?? ""));

/** Where a side of a file is, or null when it has none. */
function placeOf({ path, oldPath, status, baseEtag, headEtag }: ComparedFile, side: LineSide): Pick<Side, "path" | "etag"> | null {
  if (side === "head") return status === "deleted" ? null : { path, etag: headEtag };
  // A checkout's list always has baseEtag; only a pull request's leaves it out.
  return status === "added" || status === "untracked" ? null : { path: oldPath ?? path, etag: baseEtag ?? "" };
}

const isCurrent = (compared: ComparedFile, side: LineSide, held: Side | undefined) => {
  const place = placeOf(compared, side);
  return place === null || (held?.etag === place.etag && held.path === place.path);
};

/** The file for `Diff`, with the sides that were read, also when they are earlier ones. */
function drawn(compared: ComparedFile, { base, head }: Partial<Pick<Held, "base" | "head">>, load: () => void): ComparisonFile {
  if (compared.binary) return compared;
  const side = (name: LineSide, held: Side | undefined) => (placeOf(compared, name) ? held : null);
  const [old, now] = [side("base", base), side("head", head)];
  const current = isCurrent(compared, "base", base) && isCurrent(compared, "head", head);
  return {
    ...compared,
    ...(old !== undefined && now !== undefined && { base: old?.text ?? null, head: now?.text ?? null, binary: !!old?.binary || !!now?.binary, truncated: !!old?.truncated || !!now?.truncated }),
    ...(!current && { load }),
  };
}

function openComparison(key: string) {
  const { target } = JSON.parse(key) as { target: ComparisonTarget | null };
  let state: Omit<ComparisonState, "reload"> = { loading: target !== null };
  let tell = () => {};
  let held = new Map<string, Held>();
  /** Ends what is read once nothing is subscribed. */
  let open = new AbortController();
  let reading: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Something changed while the list was read. */
  let missed = false;
  let tookMs = 0;
  /** The checkout's etag as the watch last told it, and as the last list that was read had it. */
  let seen: string | undefined;
  let answered: string | undefined;
  /** What is wrong with the watch, while the checkout can still be compared. */
  let unwatched: Pick<ComparisonState, "error" | "code"> = {};
  const set = (next: typeof state) => { state = next; tell(); };

  async function sideOf(one: Held, name: LineSide): Promise<Side | undefined> {
    const place = placeOf(one.compared, name);
    if (!target || !place || isCurrent(one.compared, name, one[name])) return one[name];
    const side = sideName(target[name] ?? { kind: name === "base" ? "merge-base" : "working-tree" });
    const { exists, text, contents = "", binary, truncated } = await ask("diff.file", { project: target.project, worktree: target.worktree, side, ...place }, open.signal);
    return { ...place, text: exists ? text ?? (binary ? "" : new TextDecoder().decode(bytes(contents))) : null, binary, truncated };
  }

  function put(one: Held, file: ComparisonFile) {
    if (held.get(file.path) !== one || !state.data) return;
    one.file = file;
    set({ ...state, data: { ...state.data, items: state.data.items.map((other) => (other.path === file.path ? file : other)) } });
  }

  async function load(one: Held): Promise<void> {
    if (one.reading) return;
    one.reading = true;
    const { error: failed, ...file } = one.file;
    if (failed !== undefined) put(one, file);
    const { signal } = open;
    try {
      const [base, head] = await Promise.all([sideOf(one, "base"), sideOf(one, "head")]);
      if (base) one.base = base;
      if (head) one.head = head;
      put(one, drawn(one.compared, one, () => undefined));
    } catch (e) {
      // The list is an old one by now. The next has the file's etags.
      const changed = e instanceof Failure && e.code === "changed";
      one.again = changed || signal.aborted || e instanceof Cancelled;
      if (changed) later();
      else if (!one.again) put(one, { ...file, error: e instanceof Error ? e.message : String(e) });
    } finally {
      one.reading = false;
    }
  }

  function take(compared: ComparedFile): Held {
    const last = held.get(compared.path);
    const same = last && JSON.stringify(last.compared) === JSON.stringify(compared);
    if (same && !last.again) return last;
    const one: Held = { compared, file: compared, base: last?.base, head: last?.head, reading: false, again: false };
    one.file = drawn(compared, one, () => { void load(one); });
    return one;
  }

  function show(compared: readonly ComparedFile[], { items: _, next: __, patch: ___, ...rest }: Differences) {
    held = new Map(compared.map((file) => [file.path, take(file)]));
    const items = [...held.values()].map(({ file }) => file);
    const { items: before, ...last } = state.data ?? { items: [] };
    const all = { ...rest };
    // The etag moves with changes that leave this comparison as it was: that alone keeps the list.
    const same = items.length === before.length && items.every((file, i) => file === before[i]) && JSON.stringify({ ...all, etag: "" }) === JSON.stringify({ ...last, etag: "" });
    set({ loading: false, data: same ? state.data : { items, ...all }, ...unwatched });
  }

  async function read(): Promise<void> {
    if (!target) return;
    clearTimeout(timer);
    reading?.abort();
    timer = undefined;
    missed = false;
    const { signal } = reading = new AbortController();
    const start = performance.now();
    // The first list shows as it comes, and a later one takes its place when all of it is here.
    const shown = () => (!state.data || state.data.more ? state.data?.items.length ?? -1 : Infinity);
    try {
      const compared: ComparedFile[] = [];
      let etag: string | undefined;
      for (let after: string | undefined, more = true; more; more = after !== undefined) {
        const { project, worktree, base, head, paths } = target;
        const page = await ask("diff.get", {
          project, worktree, ...(base && { base: sideName(base) }), ...(head && { head: sideName(head) }), ...(paths && { paths: [...paths] }), ...(after !== undefined && { after }),
        }, signal);
        if (signal.aborted) return;
        compared.push(...page.items);
        etag = page.etag;
        after = page.next;
        if (after === undefined || compared.length > shown()) show(compared, page);
      }
      answered = etag;
      // The list was read beside the watch's first answer: another state than that one's is read again.
      if (seen !== undefined && etag !== seen) missed = true;
    } catch (e) {
      if (signal.aborted || e instanceof Cancelled) return;
      if (e instanceof Failure && e.code === "changed") missed = true;
      else set({ ...state, loading: false, error: e instanceof Error ? e.message : String(e), ...(e instanceof Failure && { code: e.code }) });
    }
    tookMs = performance.now() - start;
    reading = undefined;
    if (missed) later();
  }

  /** Compares again after a change, at a pace that leaves the machine to whatever is making the changes. */
  function later() {
    if (reading) missed = true;
    else timer ??= setTimeout(() => { void read(); }, listPace(tookMs));
  }

  return {
    get: () => state,
    reload: () => {
      for (const one of held.values()) if (one.file.error !== undefined) one.again = true;
      void read();
    },
    subscribe: (notify: () => void) => {
      if (!target) return () => {};
      tell = notify;
      open = new AbortController();
      seen = undefined;
      let first = true;
      /** The watch has an answer, if only the last one. */
      let known = false;
      const { project, worktree } = target;
      // The list is read at once, beside the watch rather than after its first answer: a list of
      // another state than that answer names is read again. The checkout's etag in diff.get's
      // answer is the watch's (taken before the comparison), so the two can be told apart.
      // Its etag alone costs no comparison: the list is read again here, at the pace of the checkout.
      void read();
      const unwatch = isFixed(target.base) && isFixed(target.head) ? undefined : client.watch("diff.get", { project, worktree }, (changes) => {
        unwatched = changes.ok ? {} : { error: changes.error, code: changes.code };
        const last = seen;
        if (changes.ok) seen = changes.data.etag;
        // The checkout is gone, or not for the page to read any more.
        const lost = changes.data === undefined && (known || (!changes.ok && changes.code === "untrusted"));
        known = changes.data !== undefined;
        if (first) {
          // A list that is in already, or that failed: what the watch says goes with it now.
          if (!reading && changes.ok && answered !== seen) later();
          else if (!reading && !changes.ok) set({ ...state, loading: false, ...unwatched });
        } else if (lost) {
          reading?.abort();
          reading = undefined;
          clearTimeout(timer);
          timer = undefined;
          set({ loading: false, ...unwatched });
        } else if (!changes.ok) set({ ...state, loading: false, ...unwatched });
        else if (seen !== last || state.error !== undefined) later();
        first = false;
      }, { select: ["etag"] });
      return () => {
        unwatch?.();
        open.abort();
        reading?.abort();
        reading = undefined;
        clearTimeout(timer);
        timer = undefined;
      };
    },
  };
}

/**
 * The files that differ between two sides of a checkout, as they are now: compared again after
 * each change, at the pace of the repository. Give `data.items` to `Diff`, which has the
 * contents of a file read when it shows it. Null compares nothing. Holds one of the page's 16
 * watches, and none between two commits or with an empty side.
 */
export function useComparison(target: ComparisonTarget | null): ComparisonState {
  const instance = useInstance();
  const key = JSON.stringify({ target, instance });
  const opened = useMemo(() => openComparison(key), [key]);
  const state = useSyncExternalStore(opened.subscribe, opened.get);
  return useMemo(() => ({ ...state, reload: opened.reload }), [state, opened]);
}
