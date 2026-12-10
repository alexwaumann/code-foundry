/**
 * ThreadService.PageStorage / SetPageStorage (docs/notes/bridge-fix-storage.md): each
 * thread's own page storage, in memory for the mock's life; emptied on reset. Full past 256
 * KiB per thread, as the daemon. The GUI keeps a page's storage for its file instead
 * (PageService, mock/pages.ts; docs/notes/page-storage-per-file.md): this answers for an
 * older GUI, as the daemon's does.
 */
import { Code, ConnectError } from "@connectrpc/connect";

const MAX = 256 << 10;
/** pagestorage.KeyMax: a key's length in bytes. */
const KEY_MAX = 1024;
const byThread = new Map<string, Record<string, string>>();

export function pageStorageOf(threadId: string): Record<string, string> {
  return { ...byThread.get(threadId) };
}

/** The daemon's refusal of a storage write (storageError over pagestorage.ErrInvalid). */
const invalid = (what: string) => new ConnectError(`invalid argument: invalid page storage: ${what}`, Code.InvalidArgument);

/**
 * pagestorage.Check: an empty key, a key over 1024 bytes, or a value (when set) that is not
 * JSON. The daemon checks these before it looks for the thread.
 */
export function checkPageStorage(key: string, value: string | undefined): void {
  if (key === "") throw invalid("page storage needs a key");
  if (Buffer.byteLength(key, "utf8") > KEY_MAX) throw invalid(`page storage keys are at most ${String(KEY_MAX)} bytes`);
  if (value === undefined) return;
  try {
    JSON.parse(value);
  } catch {
    throw invalid(`page storage value for ${JSON.stringify(key)} is not JSON`);
  }
}

export function setPageStorage(threadId: string, key: string, value: string | undefined): Record<string, string> {
  checkPageStorage(key, value);
  let vals = pageStorageOf(threadId);
  if (value === undefined) vals = Object.fromEntries(Object.entries(vals).filter(([k]) => k !== key));
  else {
    vals[key] = value;
    if (JSON.stringify(Object.fromEntries(Object.entries(vals).map(([k, v]) => [k, JSON.parse(v) as unknown]))).length > MAX) {
      throw invalid("page storage is full (256 KiB per thread); remove something first");
    }
  }
  byThread.set(threadId, vals);
  return { ...vals };
}

export function resetPageStorage(): void {
  byThread.clear();
}
