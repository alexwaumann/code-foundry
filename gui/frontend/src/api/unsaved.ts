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
}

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
 * the file that has it now (Overwrite), with `create` where nothing is.
 */
export async function saveText(ctx: UiContextView, path: string, opts: { etag?: string; create?: boolean }, conn: DaemonConnection = daemon): Promise<UnsavedSaved> {
  const args: Record<string, string> = { path };
  if (opts.etag) args.etag = opts.etag;
  if (opts.create === true) args.create = "true";
  const res = await invokeCommand("file.write", ctx, args, conn);
  return JSON.parse(res.resultJson) as UnsavedSaved;
}
