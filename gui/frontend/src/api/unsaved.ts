/**
 * The text the user typed in a File tab and has not saved, which the daemon holds in memory so
 * that it outlives this window (internal/command commands_file_unsaved.go): handed in, read back,
 * saved and dropped by the user's window alone. The text is never logged, put in an error or kept
 * in the browser's storage: an edited file is often a secret.
 */
import { ConnectError } from "@connectrpc/connect";
import { CommandFailedSchema } from "@/gen/codefoundry/v1/command_pb";
import { invokeCommand, type UiContextView } from "./command";
import { daemon, type DaemonConnection } from "./endpoint";

/** One file with unsaved text. `text` only when that file was asked for. */
export interface UnsavedFile {
  /** Where the file's symlinks lead. */
  path: string;
  /** The path as the last hand-in gave it. */
  asked: string;
  /** Stands for this text: the next hand-in, save or drop of the file names it. */
  etag: string;
  /** The etag of the file the text was typed over; "" for a file that was not there. */
  base: string;
  size: number;
  text?: string;
}

/** What a save wrote. */
export interface UnsavedSaved {
  path: string;
  /** The file's now. */
  etag: string;
  size: number;
  created: boolean;
  /** Newer text came in during the save, from another tab, and is held. */
  unsaved: boolean;
  /** With tell: why the thread that asked was not told, the save standing all the same. */
  untold?: string;
  /** The layout's revision with what the save did to requests to edit the file (askSaved, the one it ended). */
  layoutRevision?: number;
}

/** What starts the warning of a save whose thread was not told (internal/command commands_file_ask.go UntoldWarning). */
const UNTOLD = "the thread that asked was not told: ";

/**
 * The daemon would not take it, as what it holds moved on: another tab or window handed in
 * newer text of the file, the file changed or went since the text was typed over it, or nothing
 * is held to save.
 */
export function isChanged(err: unknown): boolean {
  return err instanceof ConnectError && err.findDetails(CommandFailedSchema)[0]?.code === "changed";
}

// Each takes the window's context: the daemon lets in only a call of the app's own controls.

/** file.edit: hands `text` in, typed over `etag` (the last hand-in's, or the file's for a first one). Gives the text's etag. */
export async function handInText(ctx: UiContextView, path: string, text: string, etag: string, conn: DaemonConnection = daemon): Promise<string> {
  const res = await invokeCommand("file.edit", ctx, { path, text, etag }, conn);
  return (JSON.parse(res.resultJson) as { etag: string }).etag;
}

/**
 * file.edit of the text a page typed (`base`: what a relative path is under, "" for none), typed
 * over `etag` ("" for a file that was not there). Gives the text's etag, and where the file's
 * links lead.
 */
export async function handInPageText(ctx: UiContextView, file: { path: string; base: string }, text: string, etag: string, conn: DaemonConnection = daemon): Promise<{ etag: string; path: string }> {
  const res = await invokeCommand("file.edit", ctx, { path: file.path, ...(file.base && { base: file.base }), text, ...(etag && { etag }) }, conn);
  const { etag: now, path } = JSON.parse(res.resultJson) as { etag: string; path?: string };
  return { etag: now, path: path ?? "" };
}

/** file.discard: drops the file's text, while it is still `etag`'s when given. Whether there was any. */
export async function dropText(ctx: UiContextView, path: string, etag: string | null, conn: DaemonConnection = daemon): Promise<boolean> {
  const res = await invokeCommand("file.discard", ctx, etag ? { path, etag } : { path }, conn);
  return (JSON.parse(res.resultJson) as { discarded: boolean }).discarded;
}

/** file.unsaved with a path: that file's text; null when none is held. */
export async function readText(ctx: UiContextView, path: string, conn: DaemonConnection = daemon): Promise<UnsavedFile | null> {
  const res = await invokeCommand("file.unsaved", ctx, { path }, conn);
  return (JSON.parse(res.resultJson) as { files: UnsavedFile[] }).files[0] ?? null;
}

/** file.unsaved: every file with unsaved text, without the texts. */
export async function listUnsaved(ctx: UiContextView, conn: DaemonConnection = daemon): Promise<UnsavedFile[]> {
  const res = await invokeCommand("file.unsaved", ctx, {}, conn);
  return (JSON.parse(res.resultJson) as { files: UnsavedFile[] }).files;
}

/**
 * file.write without text: saves the held text over the file it was typed over; with `etag` over
 * the file that has it now (Overwrite), with `create` where nothing is. With `tell`, a request to
 * edit the file (file.open --edit): once the save stood the daemon ends it and tells its thread
 * that the file was saved. With `saved` too, nothing is written: the user saved it already since
 * the request, and the thread is told while the file is still that.
 */
export async function saveText(ctx: UiContextView, path: string, opts: { etag?: string; create?: boolean; tell?: string; saved?: boolean }, conn: DaemonConnection = daemon): Promise<UnsavedSaved> {
  const args: Record<string, string> = { path };
  if (opts.etag) args.etag = opts.etag;
  if (opts.create === true) args.create = "true";
  if (opts.tell) args.tell = opts.tell;
  if (opts.saved === true) args.saved = "true";
  const res = await invokeCommand("file.write", ctx, args, conn);
  const untold = res.warnings?.find((w) => w.startsWith(UNTOLD));
  return {
    ...(JSON.parse(res.resultJson) as UnsavedSaved),
    ...(untold !== undefined ? { untold: untold.slice(UNTOLD.length) } : {}),
    ...(res.layoutRevision ? { layoutRevision: res.layoutRevision } : {}),
  };
}
