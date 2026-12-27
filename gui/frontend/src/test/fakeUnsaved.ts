/**
 * A fake of the daemon's unsaved text for tests of the File tab's edit store: `@/api/unsaved` with
 * the mock daemon's own store (mock/unsaved.ts MockUnsaved) behind file.edit, file.discard and
 * file.unsaved, and file.write without text saving through `write`, a write of the disk that the
 * test answers, so that a test says what the disk did as it always has. Its etags are a version's
 * size and time ("4:100"), so versions compare as they did by those.
 *
 * A save answers the requests to edit the file in the fake layout (test/fakeLayout.ts) as the
 * daemon does (internal/command commands_file_ask.go): each records the save (askSaved), and
 * with tell that request ends and `tell`, which the test answers, stands for telling its thread.
 * The disk is the test's, so a tell with nothing to write (saved) trusts the request's askSaved.
 *
 *   vi.mock("@/api/unsaved", async (orig) => (await import("@/test/fakeUnsaved")).fakeUnsavedApi(await orig(), (...a) => api.write(...a)));
 *
 * Call `resetFakeUnsaved()` between tests.
 */
import { Code, ConnectError } from "@connectrpc/connect";
import type { FileVersion } from "@/api/files";
import type { UnsavedFile } from "@/api/unsaved";
import { CommandFailedSchema } from "@/gen/codefoundry/v1/command_pb";
import { ASK_PARAMS } from "@/surfaces/fileTarget";
import { findTab, panes } from "../../mock/layoutcore/model";
import { MockUnsaved, type UnsavedText } from "../../mock/unsaved";
import { daemonApply, fakeLayoutState } from "./fakeLayout";

type UnsavedApi = typeof import("@/api/unsaved");

/** What the disk did with a write: a conflict wrote nothing, and size and time are of what is there. */
export interface FileWriteView extends FileVersion {
  path: string;
  conflict: boolean;
  /** With conflict: nothing is at the path. */
  notFound: boolean;
}

/** A write of the disk: base, path, text, the version it replaces, and force or create. */
export type FakeWrite = (base: string, path: string, text: string, version: FileVersion, how: { force?: boolean; create?: boolean }) => Promise<FileWriteView>;

/** The daemon telling `thread` that the file of request `ask` was saved: it resolves once told, and rejects with why not. */
export type FakeTell = (thread: string, ask: string) => Promise<unknown>;

/** A request standing in a File tab of the fake layout. */
interface Request {
  tab: string;
  id: string;
  thread: string;
  saved: string;
}

/** The requests standing in File tabs of `path`, in every space. */
function requestsOf(path: string): Request[] {
  const out: Request[] = [];
  for (const sp of fakeLayoutState().spaces) {
    for (const p of panes(sp.root)) {
      for (const t of p.tabs ?? []) {
        const q = t.params ?? {};
        if (t.kind === "file" && q.path === path && q.askId && q.asker) out.push({ tab: t.id, id: q.askId, thread: q.asker, saved: q.askSaved ?? "" });
      }
    }
  }
  return out;
}

/** The daemon's answer: the save recorded on each request that still stands as it was, `tell`'s ended first and its thread told. */
async function answer(requests: readonly Request[], etag: string, ask: string, tell: FakeTell): Promise<{ untold?: string; layoutRevision?: number }> {
  // The request as it was looked at, before the write: told even when a newer one took its tab since.
  const asked = ask ? requests.find((k) => k.id === ask) : undefined;
  let rev = 0;
  for (const k of requests) {
    const tab = findTab(fakeLayoutState(), k.tab)?.tab;
    if (tab?.params?.askId !== k.id) continue;
    const params = k === asked ? Object.fromEntries(Object.entries(tab.params).filter(([name]) => !new Set<string>(ASK_PARAMS).has(name))) : { ...tab.params, askSaved: etag };
    rev = Math.max(rev, await daemonApply({ op: "set_tab_params", tab: k.tab, params }));
  }
  const out = rev > 0 ? { layoutRevision: rev } : {};
  if (!ask) return out;
  if (!asked) return { ...out, untold: "its request to edit the file had ended" };
  try {
    await tell(asked.thread, ask);
    return out;
  } catch (err) {
    return { ...out, untold: err instanceof Error ? err.message : String(err) };
  }
}

/** What the daemon holds, by path. */
export const fakeUnsaved = new MockUnsaved();

/** Every hand-in the daemon took, in order. */
export const handedIn: { path: string; text: string; etag: string }[] = [];

/** `down`: the next calls fail as a daemon that is not there would. `lose`: the next so many hand-ins are taken, and their answers fail on the way back as a dropped connection does. */
export const fakeDaemon = { down: false, lose: 0 };

export function resetFakeUnsaved(): void {
  fakeUnsaved.reset();
  handedIn.length = 0;
  fakeDaemon.down = false;
  fakeDaemon.lose = 0;
}

/** A refusal with CommandFailed's code "changed", as the daemon sends one. */
export function changedError(message: string): ConnectError {
  return new ConnectError(message, Code.FailedPrecondition, undefined, [{ desc: CommandFailedSchema, value: { code: "changed" } }]);
}

/** The etag of a fake version: its size and time; "" for nothing there. */
export function versionEtag(v: { size: number; modifiedAtMs: number | null; notFound?: boolean }): string {
  return v.notFound === true ? "" : `${String(v.size)}:${String(v.modifiedAtMs)}`;
}

function up(): void {
  if (fakeDaemon.down) throw new TypeError("Load failed");
}

function fileOf(t: UnsavedText, text: boolean): UnsavedFile {
  return { path: t.path, asked: t.asked, etag: t.etag, base: t.base, size: t.text.length, ...(text && { text: t.text }) };
}

/** The real `@/api/unsaved` with the daemon's side answered by the fake. */
export function fakeUnsavedApi(real: UnsavedApi, write: FakeWrite, tell: FakeTell = () => Promise.resolve()): UnsavedApi {
  const handInText: UnsavedApi["handInText"] = (_ctx, path, text, etag) => {
    up();
    const t = fakeUnsaved.edit(path, path, text, etag);
    if (t === "behind") return Promise.reject(changedError(`newer unsaved text of ${path} is held, from another tab or window: this text was not taken`));
    if (t === "large") return Promise.reject(new ConnectError("text is too large", Code.InvalidArgument));
    if (t === "full") return Promise.reject(new ConnectError("unsaved text already takes 64 MiB, the most Code Foundry keeps: save or discard another file's to make room", Code.ResourceExhausted));
    handedIn.push({ path, text, etag });
    if (fakeDaemon.lose > 0) {
      fakeDaemon.lose -= 1;
      return Promise.reject(new TypeError("Load failed"));
    }
    return Promise.resolve(t.etag);
  };
  return {
    ...real,
    handInText,
    // A page's file is named as the page named it; these tests name it whole.
    handInPageText: (ctx, file, text, etag) => handInText(ctx, file.path, text, etag).then((now) => ({ etag: now, path: file.path })),
    dropText: (_ctx, path, etag) => {
      up();
      const r = fakeUnsaved.discard(path, etag ?? "");
      if (r === "behind") return Promise.reject(changedError(`newer unsaved text of ${path} was handed in since, from another tab or window: nothing was dropped`));
      return Promise.resolve(r);
    },
    readText: (_ctx, path) => {
      up();
      const t = fakeUnsaved.get(path);
      return Promise.resolve(t ? fileOf(t, true) : null);
    },
    listUnsaved: () => {
      up();
      return Promise.resolve(fakeUnsaved.list().map((t) => fileOf(t, false)));
    },
    saveText: async (_ctx, path, opts) => {
      up();
      const ask = opts.tell ?? "";
      if (opts.saved === true) {
        const k = requestsOf(path).find((r) => r.id === ask);
        if (!k?.saved) throw changedError(`${path} is not as the user's save left it, so nothing was told`);
        return { path, etag: k.saved, size: 0, created: false, unsaved: false, ...(await answer([k], k.saved, ask, tell)) };
      }
      const t = fakeUnsaved.get(path);
      if (!t) throw changedError(`${path} has no unsaved text: it was saved or dropped since, or Code Foundry restarted. Nothing was written`);
      // Over what is there now (Overwrite), as a new file, or over the version the text was typed over.
      const force = opts.etag !== undefined || (opts.create === true && t.base !== "");
      const create = !force && (opts.create === true || t.base === "");
      // Looked at before the write: a request that comes while it runs is not answered by it.
      const requests = requestsOf(path);
      const r = await write("", path, t.text, { size: 0, modifiedAtMs: null, etag: opts.etag ?? t.base }, force ? { force: true } : create ? { create: true } : {});
      if (r.conflict) throw changedError(`${path} changed since the unsaved text was typed over it, so nothing was written`);
      const etag = r.etag ?? versionEtag(r);
      const held = fakeUnsaved.saved(path, t.etag, etag);
      return { path, etag, size: r.size, created: create, unsaved: held, ...(await answer(requests, etag, ask, tell)) };
    },
  };
}
