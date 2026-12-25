/**
 * A fake of the daemon's unsaved text for tests of the File tab's edit store: `@/api/unsaved` with
 * the mock daemon's own store (mock/unsaved.ts MockUnsaved) behind file.edit, file.discard and
 * file.unsaved, and file.write without text saving through `write`, a writeFile (api/files.ts) the
 * test answers, so that a test says what the disk did as it always has. Its etags are a version's
 * size and time ("4:100"), so versions compare as they did by those.
 *
 *   vi.mock("@/api/unsaved", async (orig) => (await import("@/test/fakeUnsaved")).fakeUnsavedApi(await orig(), (...a) => api.write(...a)));
 *
 * Call `resetFakeUnsaved()` between tests.
 */
import { Code, ConnectError } from "@connectrpc/connect";
import type { FileVersion, FileWriteView } from "@/api/files";
import type { UnsavedFile } from "@/api/unsaved";
import { CommandFailedSchema } from "@/gen/codefoundry/v1/command_pb";
import { MockUnsaved, type UnsavedText } from "../../mock/unsaved";

type UnsavedApi = typeof import("@/api/unsaved");

/** writeFile's shape: base, path, text, the version it replaces, and force or create. */
export type FakeWrite = (base: string, path: string, text: string, version: FileVersion, how: { force?: boolean; create?: boolean }) => Promise<FileWriteView>;

/** What the daemon holds, by path. */
export const fakeUnsaved = new MockUnsaved();

/** Every hand-in the daemon took, in order. */
export const handedIn: { path: string; text: string; etag: string }[] = [];

/** Set to make the next calls fail as a daemon that is not there would. */
export const fakeDaemon = { down: false };

export function resetFakeUnsaved(): void {
  fakeUnsaved.reset();
  handedIn.length = 0;
  fakeDaemon.down = false;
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
export function fakeUnsavedApi(real: UnsavedApi, write: FakeWrite): UnsavedApi {
  return {
    ...real,
    handInText: (_ctx, path, text, etag) => {
      up();
      const t = fakeUnsaved.edit(path, path, text, etag);
      if (t === "behind") return Promise.reject(changedError(`newer unsaved text of ${path} is held, from another tab or window: this text was not taken`));
      if (t === "large") return Promise.reject(new ConnectError("text is too large", Code.InvalidArgument));
      if (t === "full") return Promise.reject(new ConnectError("unsaved text already takes 64 MiB, the most Code Foundry keeps: save or discard another file's to make room", Code.ResourceExhausted));
      handedIn.push({ path, text, etag });
      return Promise.resolve(t.etag);
    },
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
      const t = fakeUnsaved.get(path);
      if (!t) throw changedError(`${path} has no unsaved text: it was saved or dropped since, or Code Foundry restarted. Nothing was written`);
      // Over what is there now (Overwrite), as a new file, or over the version the text was typed over.
      const force = opts.etag !== undefined || (opts.create === true && t.base !== "");
      const create = !force && (opts.create === true || t.base === "");
      const r = await write("", path, t.text, { size: 0, modifiedAtMs: null, etag: opts.etag ?? t.base }, force ? { force: true } : create ? { create: true } : {});
      if (r.conflict) throw changedError(`${path} changed since the unsaved text was typed over it, so nothing was written`);
      const etag = r.etag ?? versionEtag(r);
      const held = fakeUnsaved.saved(path, t.etag, etag);
      return { path, etag, size: r.size, created: create, unsaved: held };
    },
  };
}
