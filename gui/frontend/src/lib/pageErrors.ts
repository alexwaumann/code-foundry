/**
 * The errors a page's bridge answered (docs/notes/bridge-fix-c-gui.md): what the strip's
 * badge counts and its popover lists, and the message "Ask Claude" puts in the thread's
 * composer. A page's mistakes (a misspelt arg, a verb or resource not there) otherwise reach
 * no one but the user, and Claude, who wrote the page, never sees them. A trusted page that
 * stays up after an uncaught failure of its own lists that too. Pure.
 */
import type { PageErrorCode } from "@/pagelib/operations";

/** The codes a page's strip reports: the page's own mistakes and the app's failures. Not what the user or the page did ("declined", "gesture", "cancelled"), nor "untrusted", which the footer says. */
export const REPORTED_CODES: ReadonlySet<PageErrorCode> = new Set(["invalid", "not-found", "changed", "unavailable", "timeout", "too-large", "too-many", "failed"]);

/** Those of a read or a watch: a page shows itself what is only away for now or not there. */
export const READ_REPORTED: ReadonlySet<PageErrorCode> = new Set(["invalid", "too-large", "too-many", "failed"]);

/** How many distinct errors a frame keeps (the latest). */
export const PAGE_ERRORS_MAX = 5;

export interface PageError {
  /** What the page called: a verb, or `cf.watch("<resource>")`; what happened, for a failure of its own. */
  call: string;
  code: PageErrorCode;
  message: string;
  /** When it last happened, epoch ms. */
  atMs: number;
  /** How many times it happened since the frame loaded. */
  count: number;
}

/** list with one more error: a repeat of one listed (same call, code and message) moves to the end with its count up; the oldest go past PAGE_ERRORS_MAX. */
export function addPageError(list: readonly PageError[], e: Omit<PageError, "count">): PageError[] {
  const same = list.find((x) => x.call === e.call && x.code === e.code && x.message === e.message);
  const rest = same ? list.filter((x) => x !== same) : list;
  return [...rest, { ...e, count: (same?.count ?? 0) + 1 }].slice(-PAGE_ERRORS_MAX);
}

/** What the app knows of the document that an error is from. */
export interface ErrorSource {
  /** The plugin's HTML file. */
  entry?: string | undefined;
  /** The line breaks in front of that HTML: the SDK's script comes first in the document. */
  before?: number;
  /** URLs the document asked for that are not in its plugin, in order. */
  missing?: readonly string[];
}

/** How much of the reason a page failed for is shown. */
export const FAILURE_MAX = 300;

/** WebKit gives a page nothing but "Script error." for these. */
export const MUTED = 'An error in a plain script, a timer or an event handler. WebKit hides its message: load the script with type="module", or catch the error and pass it to reportError.';

/** Untrusted text on one line: no control or format characters (line breaks, escapes, direction marks). */
function plain(text: string, max: number): string {
  const line = text.slice(0, 4 * max).replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim();
  return line.length > max ? line.slice(0, max).trimEnd() + "…" : line;
}

const packaged = (url: string) => url.replace(/^cf-package:\/\/[^/]*\//, "");

function placeOf(where: unknown, { entry, before = 0 }: ErrorSource): string {
  if (typeof where !== "string") return "";
  // A syntax error has a line and column 0, which is no column.
  if (!where.startsWith("cf-document:")) return plain(packaged(where).replace(/(:\d+):0$/, "$1"), 300);
  const [, line, column] = /:(\d+):(\d+)$/.exec(where) ?? [];
  const own = Number(line) - before;
  // The HTML starts in the middle of a line, so the first has no column of its own.
  return entry && own > 0 ? `${entry}:${String(own)}${own > 1 && column !== "0" ? `:${String(column)}` : ""}` : "inline script";
}

/** An error of a page as one line: what happened, then the file and line where they are known. */
function textOf({ kind, message, where }: Record<string, unknown>, source: ErrorSource, max: number): string {
  if (typeof message !== "string") return "";
  const gone = [...new Set((source.missing ?? []).filter((url) => /\.m?js$/.test(url)).map((url) => plain(packaged(url), 200)))].slice(0, 3);
  const absent = gone.length > 0 ? `${gone.join(", ")} ${gone.length > 1 ? "are" : "is"} not in the plugin` : "";
  if (kind === "load") {
    const file = plain(packaged(message), 200);
    if (gone.includes(file)) return `${file} is not in the plugin`;
    return /^https?:/.test(file) ? `Could not load ${file}` : `Could not load ${file}${absent ? `: ${absent}` : " or a script it imports"}`;
  }
  const at = placeOf(where, source);
  if (message === "Script error." && !at) return MUTED;
  const text = plain(message, max);
  if (!text) return at && `An error without a message (${at})`;
  // What a dynamic import is refused with.
  if (absent && /importing a module script failed/i.test(text)) return `${text} ${absent}`;
  return text + (at && ` (${at})`);
}

/** Why a document failed (the page SDK's `cf:view:failed`), "" when it did not say. */
export function documentFailureOf(msg: Record<string, unknown>, source: ErrorSource = {}): string {
  return textOf(msg, source, FAILURE_MAX);
}

/** An uncaught failure its page survived (the page SDK's `cf:view:error`), null for any other message. */
export function documentErrorOf(msg: Record<string, unknown>, source: ErrorSource = {}): Omit<PageError, "count"> | null {
  const { type, kind, message } = msg;
  if (type !== "cf:view:error" || typeof message !== "string") return null;
  const call = kind === "rejection" ? "Unhandled rejection" : kind === "load" ? "Script not loaded" : "Uncaught error";
  return { call, code: "failed", message: textOf(msg, source, 1000), atMs: Date.now() };
}

/** A failure the document reports, as a page check lists it; null for any other message. */
export function documentProblemOf({ type, kind, message, where }: Record<string, unknown>, source: ErrorSource): { kind: "script" | "rejection" | "resource"; call: ""; code: ""; message: string; where: string } | null {
  if ((type !== "cf:view:error" && type !== "cf:view:failed") || typeof message !== "string") return null;
  if (kind === "load") return { kind: "resource", call: "", code: "", message: "", where: plain(message, 300) };
  const at = placeOf(where, source);
  return { kind: kind === "rejection" ? "rejection" : "script", call: "", code: "", message: message === "Script error." && !at ? MUTED : plain(message, 1000), where: at };
}

/** Every error's occurrences. */
export function pageErrorCount(list: readonly PageError[]): number {
  return list.reduce((n, e) => n + e.count, 0);
}

/** An error's message without the call it already names ("thread.list: unknown argument" → "unknown argument"). */
export function errorText(e: Pick<PageError, "call" | "message">): string {
  return e.message.startsWith(`${e.call}: `) ? e.message.slice(e.call.length + 2) : e.message;
}

/** The composer text "Ask Claude" puts in the thread: the page, then each error on a line. */
export function askAboutPageErrors(page: string, list: readonly PageError[]): string {
  const lines = list.map((e) => `- ${e.call}: ${e.code}: ${errorText(e)}${e.count > 1 ? ` (${String(e.count)} times)` : ""}`);
  return [`The page ${page} got ${list.length === 1 ? "this error" : "these errors"}. Please fix the page:`, ...lines].join("\n");
}
