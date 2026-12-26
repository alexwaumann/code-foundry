import type { FileAsk, FileInfo } from "@cf/view";
import { tilde } from "./paths.js";

/**
 * Text a thread wrote, shown here: a note, a thread's name. Anyone can write a model's input, so
 * it gets no layout of its own: one paragraph, its white space collapsed, with no control,
 * format or bidi characters and no towers of combining marks.
 */
export function plainLine(s: string): string {
  return s
    .replace(/[^\P{C}\s]/gu, "")
    .replace(/\s+/gu, " ")
    .replace(/(\p{M}{3})\p{M}+/gu, "$1")
    .trim();
}

/** plainLine, cut to `max` characters. */
export function plainName(s: string, max = 48): string {
  const chars = Array.from(plainLine(s));
  return chars.length > max ? `${chars.slice(0, max).join("").trimEnd()}…` : chars.join("");
}

/** plainLine, with its middle cut out past `max` characters: the end of a path is what tells it. */
export function plainPath(s: string, max = 72): string {
  const chars = Array.from(plainLine(s));
  const head = 16;
  return chars.length > max ? `${chars.slice(0, head).join("")}…${chars.slice(head + 1 - max).join("")}` : chars.join("");
}

/** Who asked, as a sentence's subject: the name quoted and cleaned. */
export function askerOf(name: string, unnamed = "A thread"): string {
  const shown = plainName(name);
  return shown ? `Thread "${shown}"` : unnamed;
}

/**
 * What the user should know about where a save lands, as facts: a link's real file, with ~ for
 * `home` only, and who else may read the file.
 */
export function factsOf(file: Pick<FileInfo, "path" | "realPath" | "mode">, home: string): string[] {
  const facts: string[] = [];
  if (file.realPath && file.realPath !== file.path) {
    const real = tilde(file.realPath, home);
    facts.push(`This path is a link: the file is really ${plainPath(real)}${plainLine(real) === real ? "" : " (its name has characters not shown here)"}.`);
  }
  const mode = file.mode ?? 0;
  const group = (mode & 0o040) !== 0;
  const others = (mode & 0o004) !== 0;
  if (group || others) facts.push(`${group && others ? "Group and others" : group ? "Group" : "Others"} can read this file (${mode.toString(8).padStart(4, "0")}).`);
  return facts;
}

/** The most of why a thread was not told that the note says: a removed thread's answer holds its name. */
const MAX_WHY = 200;

/** Save and tell wrote the file, and the thread that asked did not hear of it: why, for the user. */
export function untoldNote(threadName: string, why: string): string {
  return `Saved, but ${askerOf(threadName, "the thread")} was not told: ${plainName(why, MAX_WHY)}`;
}

/**
 * Whether Save and tell can answer the request now: with what was typed, or with nothing typed
 * when the user saved the file since the request and it is still what that save left.
 */
export function canTell(state: { unsaved: boolean; busy: boolean; conflict: unknown; creating: boolean }, ask: FileAsk, etag: string | undefined): boolean {
  if (state.busy || state.conflict !== null) return false;
  return state.unsaved || (!state.creating && !!ask.saved && ask.saved === etag);
}
