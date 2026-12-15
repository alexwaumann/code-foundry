/** A pull request's patch and its files. */
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useInstance } from "./ask";
import { bytes, client } from "./client";
import type { DiffFile } from "./Diff";
import { Failure } from "./fileParts";
import type { PageErrorCode, PullRequestRevision, PullRequestTarget } from "./operations";

/** One immutable patch, read in bounded parts. Reject on a changed base or content. The error has the `code` of "pr.diff" if there is one. */
export async function readPullRequestDiff(target: PullRequestRevision, signal?: AbortSignal) {
  const decoder = new TextDecoder();
  let text = "";
  let revision: string | undefined;
  for (let part = 0; part < 4; part++) {
    signal?.throwIfAborted();
    const result = await client.read("pr.diff", { ...target, part, revision }, signal);
    if (!result.ok) throw new Failure(result.error, result.code);
    if (result.asked || result.exitCode) throw new Error(result.message || "Could not read the diff");
    const data = result.data;
    if (!data.revision || (revision && revision !== data.revision) || data.headSha.toLowerCase() !== target.headSha.toLowerCase()) {
      throw new Failure("Diff changed while reading. Try again.", "changed");
    }
    revision = data.revision;
    text += decoder.decode(bytes(data.contents), { stream: data.more });
    if (!data.more) return { text, headSha: data.headSha, baseSha: data.baseSha, truncated: data.truncated };
  }
  throw new Failure("Diff exceeds the host limit", "too-large");
}

/** A file from the head repository. Check all three flags before expanding context. */
export async function readPullRequestFile(target: PullRequestRevision & { path: string }, signal?: AbortSignal) {
  const result = await client.read("pr.file", target, signal);
  if (!result.ok) throw new Failure(result.error, result.code);
  if (result.asked || result.exitCode) throw new Error(result.message || "Could not read the file");
  const { contents, ...flags } = result.data;
  return { ...flags, text: flags.binary ? "" : new TextDecoder().decode(bytes(contents)) };
}

/** A pull request's diff at one head commit. */
export interface PullRequestDiff {
  /** In the patch's order, each ready for `Diff`, which reads the lines that a patch leaves out when the reader asks for them. */
  files: DiffFile[];
  /** The commits that the patch is of. While a newer head is read, these are still the last one's. */
  headSha: string;
  baseSha: string;
  /** The patch was too long to be sent whole, so files at its end are missing. */
  truncated: boolean;
}

export interface PullRequestDiffState {
  /** Until the first answer. */
  loading: boolean;
  /** The last one that was read stays while another head is read, and when that fails. */
  data?: PullRequestDiff;
  error?: string;
  /** That of "pr.diff". "too-large": GitHub writes no patch of it, and will not when it is asked again. */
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
    if (head.notFound) throw new Error("the file is not in the head commit");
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
  let headSha: string | undefined;
  let reading: AbortController | undefined;
  const set = (next: typeof state) => { state = next; tell?.(); };
  async function read() {
    reading?.abort();
    if (!target || !headSha || !tell) return;
    const { signal } = reading = new AbortController();
    const at = { ...target, headSha };
    try {
      const [{ text, ...commits }, { cutPatch }] = await Promise.all([readPullRequestDiff(at, signal), import("./code/patchFiles")]);
      const files = await cutPatch(text, () => !signal.aborted);
      if (files && !signal.aborted) set({ loading: false, data: { ...commits, files: files.map((file, i) => (commits.truncated && i === files.length - 1 ? file : expandable(file, at))) } });
    } catch (e) {
      if (signal.aborted) return;
      const { code: _, ...last } = state;
      set({ ...last, loading: false, error: e instanceof Error ? e.message : String(e), ...(e instanceof Failure && e.code && { code: e.code }) });
    }
  }
  return {
    get: () => state,
    reload: () => { void read(); },
    at: (next: string | undefined) => {
      if (next === headSha) return;
      headSha = next;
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

/** A pull request's diff at a head commit, in files for `Diff`. Another `headSha` reads it again, so give the one that the page knows to be the latest. Null reads nothing. */
export function usePullRequestDiff(target: PullRequestRevision | null): PullRequestDiffState {
  const instance = useInstance();
  const key = JSON.stringify({ target: target && { repo: target.repo, number: target.number }, instance });
  const diff = useMemo(() => openDiff(key), [key]);
  const headSha = target?.headSha;
  useEffect(() => { diff.at(headSha); }, [diff, headSha]);
  const state = useSyncExternalStore(diff.subscribe, diff.get);
  return useMemo(() => ({ ...state, reload: diff.reload }), [state, diff]);
}
