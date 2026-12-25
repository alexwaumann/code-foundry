/** A pull request's patch and its files. */
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useInstance } from "./ask";
import { bytes, client } from "./client";
import type { DiffFile } from "./Diff";
import { Failure } from "./fileParts";
import type { CompareTotals, PageErrorCode, PullRequestTarget } from "./operations";
import type { CallOptions } from "./view";

/** A pull request at one head commit. */
interface PullRequestRevision extends PullRequestTarget {
  /** The full commit. */
  headSha: string;
}

/** A pull request's patch. Give both commits of the `commit` of "pr.get": the same head has another patch when its base moves. */
export interface PullRequestDiffTarget extends PullRequestRevision {
  baseSha?: string;
}

const sameCommit = (a = "", b = "") => a.toLowerCase() === b.toLowerCase();

/** One immutable patch, read in bounded parts. Reject on a changed head, base or content. The error has the `code` of "diff.get" if there is one. */
export async function readPullRequestDiff({ repo, number, headSha, baseSha }: PullRequestDiffTarget, { signal }: CallOptions = {}) {
  const decoder = new TextDecoder();
  let text = "";
  let after: string | undefined;
  let etag: string | undefined;
  let totals: CompareTotals | undefined;
  for (;;) {
    signal?.throwIfAborted();
    const result = await client.read("diff.get", { repo, number, head: headSha, ...(baseSha && { base: baseSha }), ...(after && { after }) }, { signal });
    if (!result.ok) throw new Failure(result.error, result.code);
    const { patch, next, head, base, etag: of } = result.data;
    totals ??= result.data.totals;
    if (!patch || !of || (etag && etag !== of) || !sameCommit(head.commit, headSha) || (baseSha && !sameCommit(base.commit, baseSha))) {
      throw new Failure("Diff changed while reading. Try again.", "changed");
    }
    etag = of;
    // Each part begins at a character: one of bytes, where its text was not valid, decodes alone.
    text += patch.text ?? decoder.decode(bytes(patch.contents ?? ""));
    if (!next) return { text, headSha: head.commit ?? headSha, baseSha: base.commit ?? "", truncated: patch.truncated, totals };
    after = next;
  }
}

/** A file from the head repository. Check `exists`, `binary` and `truncated` before expanding context. */
export async function readPullRequestFile({ repo, number, headSha, path }: PullRequestRevision & { path: string }, { signal }: CallOptions = {}) {
  const result = await client.read("diff.file", { repo, number, side: headSha, path }, { signal });
  if (!result.ok) throw new Failure(result.error, result.code);
  const { exists, binary, truncated, text, contents } = result.data;
  return { exists, binary, truncated, text: binary ? "" : text ?? new TextDecoder().decode(bytes(contents ?? "")) };
}

/** A pull request's diff between two commits. */
export interface PullRequestDiff {
  /** In the patch's order, each ready for `Diff`, which reads the lines that a patch leaves out when the reader asks for them. */
  files: DiffFile[];
  /** The commits that the patch is of. While a newer head is read on the same base, these are still the last one's. */
  headSha: string;
  baseSha: string;
  /** The patch was too long to be sent whole, so files at its end are missing. */
  truncated: boolean;
  /** Its files and lines, as "diff.get" counts them: of the files that arrived, when the patch was cut. */
  totals: CompareTotals;
}

export interface PullRequestDiffState {
  /** Until the first answer for this base. */
  loading: boolean;
  /** While the head changes on the same base, the last patch stays until a replacement is ready. */
  data?: PullRequestDiff;
  error?: string;
  /** That of "diff.get". "too-large": GitHub writes no patch of it, and will not when it is asked again. */
  code?: PageErrorCode;
  /** Reads it again now. */
  reload: () => void;
}

/** A file whose other lines can be read: its whole head side, asked for once. Not the last of a patch that was cut, whose own changes could pass for lines that did not change. */
function expandable(file: DiffFile, at: PullRequestRevision): DiffFile {
  if (file.binary || file.status === "added" || file.status === "deleted") return file;
  let whole: Promise<string> | undefined;
  const read = async () => {
    const head = await readPullRequestFile({ ...at, path: file.path });
    if (!head.exists) throw new Error("the file is not in the head commit");
    if (head.binary) throw new Error("the file is binary");
    if (head.truncated) throw new Error("the file is over 1 MiB");
    return head.text;
  };
  return { ...file, expand: () => whole ??= read().catch((e: unknown) => { whole = undefined; throw e; }) };
}

function openDiff(key: string) {
  const { target } = JSON.parse(key) as { target: PullRequestTarget | null };
  let state: Omit<PullRequestDiffState, "reload"> = { loading: target !== null };
  let tell: (() => void) | undefined;
  let commits: { headSha: string; baseSha: string } | undefined;
  let last: { text: string; headSha: string; truncated: boolean; files: DiffFile[] } | undefined;
  let reading: AbortController | undefined;
  const set = (next: typeof state) => { state = next; tell?.(); };
  async function read() {
    reading?.abort();
    if (!target || !commits || !tell) return;
    const { signal } = reading = new AbortController();
    const { headSha, baseSha } = commits;
    const at = { ...target, headSha };
    try {
      const [{ text, ...patch }, { cutPatch }] = await Promise.all([readPullRequestDiff({ ...at, baseSha }, { signal }), import("./code/patchFiles")]);
      // Most moves of a base change nothing here, so the files stay the same ones, with what was read of them.
      if (last?.text !== text || last.headSha !== headSha || last.truncated !== patch.truncated) {
        const files = await cutPatch(text, () => !signal.aborted);
        if (!files || signal.aborted) return;
        last = { text, headSha, truncated: patch.truncated, files: files.map((file, i) => (patch.truncated && i === files.length - 1 ? file : expandable(file, at))) };
      }
      if (!signal.aborted) set({ loading: false, data: { ...patch, files: last.files } });
    } catch (e) {
      if (signal.aborted) return;
      const { code: _, ...last } = state;
      set({ ...last, loading: false, error: e instanceof Error ? e.message : String(e), ...(e instanceof Failure && e.code && { code: e.code }) });
    }
  }
  return {
    get: () => state,
    reload: () => { void read(); },
    at: (headSha = "", baseSha = "") => {
      if (headSha === (commits?.headSha ?? "") && baseSha === (commits?.baseSha ?? "")) return;
      commits = headSha ? { headSha, baseSha } : undefined;
      // A previous base can have the very same head. Keep the parsed files for
      // reuse, but never offer the old patch for review against the new base.
      if (baseSha && !sameCommit(state.data?.baseSha, baseSha)) set({ loading: true });
      void read();
    },
    subscribe: (notify: () => void) => {
      tell = notify;
      void read();
      return () => {
        tell = undefined;
        reading?.abort();
      };
    },
  };
}

/** A pull request's diff, in files for `Diff`. Another `headSha` or `baseSha` reads it again, so give both as "pr.get" has them now. Without `baseSha` a base that moves goes unseen. Null reads nothing. */
export function usePullRequestDiff(target: PullRequestDiffTarget | null): PullRequestDiffState {
  const instance = useInstance();
  const key = JSON.stringify({ target: target && { repo: target.repo, number: target.number }, instance });
  const diff = useMemo(() => openDiff(key), [key]);
  const { headSha, baseSha } = target ?? {};
  useEffect(() => { diff.at(headSha, baseSha); }, [diff, headSha, baseSha]);
  const state = useSyncExternalStore(diff.subscribe, diff.get);
  return useMemo(() => {
    // The first render for a new base precedes the effect that starts its read.
    if (baseSha && state.data && !sameCommit(state.data.baseSha, baseSha)) return { loading: true, reload: diff.reload };
    return { ...state, reload: diff.reload };
  }, [baseSha, state, diff]);
}
