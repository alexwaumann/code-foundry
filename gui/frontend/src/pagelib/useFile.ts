import { useEffect, useMemo, useSyncExternalStore } from "react";
import { client } from "./client";
import { asBytes, asText, Failure, linesIn, PART, readEnd, readStart, type Form, type Held } from "./fileParts";
import type { FileAddress, FileTarget, PageErrorCode, ReadTypes } from "./operations";

/** Which part of a file a page has. */
export interface FileRange {
  /** Where the part begins and ends in the file, in bytes. */
  start: number;
  end: number;
  /** The whole file's, in bytes. */
  size: number;
  /** The part is all of the file. */
  whole: boolean;
  /** The file is not text. */
  binary: boolean;
  /** The file's when it was read, as in "file.stat". */
  revision: string;
}
/** `text` is empty for a binary file. What is not valid UTF-8 in it reads as �. */
export interface FileText extends FileRange { text: string }
export interface FileBytes extends FileRange { bytes: Uint8Array<ArrayBuffer> }

export interface FileState<T> {
  /** Until the first answer. */
  loading: boolean;
  /** The last one that was read stays while the file is read again, and when that fails. */
  data?: T;
  error?: string;
  /** "not-found": nothing is at the path. The file is read once it is there. */
  code?: PageErrorCode;
  /** Reads as much again, from the start of a file that is not here whole. */
  more: () => void;
  /** Reads the file again now. No change needs it. */
  reload: () => void;
}

export interface FileOptions {
  /** "start", which is the default, or "end" for a file that something writes to, such as a log:
   * its last lines, and then each change adds what was written. The first lines go once there is
   * twice the limit. */
  from?: "start" | "end";
  /** How many bytes to read: 4 MiB from the start and 1 MiB from the end, which is the most there. */
  limit?: number;
  /** A line, counted from 1, to read on to from the start, whatever the limit. */
  line?: number;
}

/** The page was given another target, so what was asked for the one before is over. */
class Cancelled extends Error {}

async function ask<K extends "file.read" | "file.url">(name: K, args: ReadTypes[K][0], signal: AbortSignal): Promise<ReadTypes[K][1]> {
  const result = await (client.read as (name: K, args: ReadTypes[K][0], signal: AbortSignal) => ReturnType<typeof client.read<K>>)(name, args, signal);
  if (!result.ok && result.reason === "cancelled") throw new Cancelled();
  if (!result.ok) throw new Failure(result.error, result.code);
  if (result.asked) throw new Failure(result.message);
  return result.data;
}

type State<T> = Pick<FileState<T>, "loading" | "data" | "error" | "code">;

/**
 * What is read of one file, for as long as something is subscribed. It is read at once, and
 * again after each change that the watch tells of. A change during a read is read after it, so
 * that a file written to all the time still shows.
 */
function follow<T extends { revision: string }>(target: FileTarget | null, watched: boolean, load: (target: FileTarget, signal: AbortSignal, again: boolean) => Promise<T>) {
  let state: State<T> = { loading: target !== null };
  let tell = () => {};
  let reading: AbortController | undefined;
  /** The revision that the watch told of during a read. */
  let waiting: string | undefined;
  /** What is wrong with the watch, while the file itself can still be read. */
  let unwatched: Pick<State<T>, "error" | "code"> = {};
  const set = (next: State<T>) => { state = next; tell(); };
  async function read(again = false): Promise<void> {
    if (!target) return;
    reading?.abort();
    const { signal } = reading = new AbortController();
    try {
      const data = await load(target, signal, again);
      if (signal.aborted) return;
      set({ loading: false, data, ...unwatched });
    } catch (e) {
      if (signal.aborted || e instanceof Cancelled) return;
      set({ ...state, loading: false, error: e instanceof Error ? e.message : String(e), ...(e instanceof Failure && { code: e.code }) });
    }
    reading = undefined;
    const now = waiting;
    waiting = undefined;
    if (now !== undefined && now !== state.data?.revision) void read();
  }
  function stop() {
    reading?.abort();
    reading = waiting = undefined;
  }
  return {
    get: () => state,
    read,
    subscribe: (notify: () => void) => {
      if (!target) return () => {};
      tell = notify;
      void read();
      const unwatch = watched ? client.watch("file.stat", target, (stat) => {
        unwatched = stat.ok ? {} : { error: stat.error, code: stat.code };
        if (!stat.ok) {
          set({ ...(!stat.revoked && state), loading: false, ...unwatched });
        } else if (!stat.data.exists) {
          stop();
          set({ ...state, loading: false, error: `Nothing is at ${stat.data.path}`, code: "not-found" });
        } else if (reading) {
          waiting = stat.data.revision;
        } else if (state.error !== undefined || stat.data.revision !== state.data?.revision) {
          void read();
        }
      }) : undefined;
      return () => { unwatch?.(); stop(); };
    },
  };
}

/** What a hook reads belongs to the page's target, so that a page given another one starts anew. */
const useInstance = () => useSyncExternalStore(client.observe, () => client.getSnapshot()?.instance);

function textOf<V>({ value, mark: _, ...held }: Held<V>, name: "text" | "bytes"): FileText & FileBytes {
  return { ...held, whole: held.start === 0 && held.end >= held.size && !(held.binary && name === "text"), [name]: value } as unknown as FileText & FileBytes;
}

function openFile<V>(key: string, form: Form<V>) {
  const { target, from, limit: asked } = JSON.parse(key) as { target: FileTarget | null; from: "start" | "end"; limit?: number };
  const step = asked ?? (from === "end" ? PART : 4 * PART);
  const wants = { limit: step, line: 0 };
  let held: Held<V> | undefined;
  const file = follow(target, true, async (target, signal, again) => {
    const part = (args: ReadTypes["file.read"][0]) => ask("file.read", args, signal);
    const next = from === "end" ? await readEnd(part, target, form, step, held) : await readStart(part, target, form, () => wants, again ? held : undefined);
    signal.throwIfAborted();
    held = next;
    return textOf(next, form.textOnly ? "text" : "bytes");
  });
  /** What is held, when there is more of the file. */
  const short = () => (target && from === "start" && held && held.end < held.size ? held : undefined);
  return {
    ...file,
    more: () => {
      const now = short();
      if (!now) return;
      wants.limit = now.end + step;
      void file.read(true);
    },
    reload: () => {
      held = undefined;
      void file.read();
    },
    need: (line: number) => {
      wants.line = line;
      const now = short();
      if (typeof now?.value === "string" && !now.binary && linesIn(now.value) < line) void file.read(true);
    },
  };
}

/**
 * A file's text, or its bytes with `as: "bytes"`, as it is on the disk now: read in parts, and
 * again after each change. A null file reads nothing. Holds one of the page's 16 watches.
 */
export function useFile(file: FileTarget | null, options?: FileOptions & { as?: "text" }): FileState<FileText>;
export function useFile(file: FileTarget | null, options: Omit<FileOptions, "line"> & { as: "bytes" }): FileState<FileBytes>;
export function useFile(file: FileTarget | null, { as = "text", from = "start", limit, line = 0 }: FileOptions & { as?: "text" | "bytes" } = {}): FileState<FileText & FileBytes> {
  const instance = useInstance();
  const key = JSON.stringify({ target: file, from, limit, instance });
  const opened = useMemo(() => (as === "text" ? openFile(key, asText) : openFile(key, asBytes)), [key, as]);
  const state = useSyncExternalStore(opened.subscribe, opened.get);
  useEffect(() => { opened.need(line); }, [opened, line]);
  return useMemo(() => ({ ...state, more: opened.more, reload: opened.reload }), [state, opened]);
}

export interface FileUrlState {
  /** Until the first answer. */
  loading: boolean;
  /** Its `url` is for `src`, or for a library that loads by address. A file that changed has another one. */
  data?: FileAddress;
  error?: string;
  code?: PageErrorCode;
  /** Asks for another address, once for each revision of the file. For the element's onError: an address ends when Code Foundry restarts. */
  onError: () => void;
}

/** An address for a file, such as an image or a video, and another one after each change. A null file has none. */
export function useFileUrl(file: FileTarget | null): FileUrlState {
  return useAddress(file, true);
}

/** Addresses without a watch are asked for one after another: a document can have more images than calls may wait. */
let last: Promise<unknown> = Promise.resolve();
function inLine<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  const turn = last.then(() => {
    if (signal.aborted) throw new Cancelled();
    return run();
  });
  last = turn.catch(() => {});
  return turn;
}

function openAddress(key: string, watched: boolean) {
  const { target } = JSON.parse(key) as { target: FileTarget | null };
  const file = follow(target, watched, (target, signal) => (watched ? ask("file.url", target, signal) : inLine(signal, () => ask("file.url", target, signal))));
  let tried: string | undefined;
  return {
    ...file,
    onError: () => {
      const revision = file.get().data?.revision;
      if (revision === undefined || revision === tried) return;
      tried = revision;
      void file.read();
    },
  };
}

/** Without `watched` the address is of the file as it is when it is first asked for. */
export function useAddress(file: FileTarget | null, watched: boolean): FileUrlState {
  const instance = useInstance();
  const key = JSON.stringify({ target: file, instance });
  const address = useMemo(() => openAddress(key, watched), [key, watched]);
  const state = useSyncExternalStore(address.subscribe, address.get);
  return useMemo(() => ({ ...state, onError: address.onError }), [state, address]);
}
