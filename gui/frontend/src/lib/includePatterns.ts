/**
 * Include patterns: git-ignored files that file search lists anyway. Two lists: the
 * files.include_ignored setting and each project's own (ProjectView.includeIgnored, set
 * whole through project.edit --include-ignored). Validation is the daemon's; the GUI only refuses
 * what would silently turn one pattern into several (a comma).
 */

import { settingList } from "./settingList";

export const INCLUDE_SETTING = "files.include_ignored";

/** The setting's value as patterns, repeats dropped. */
export function parseIncludeSetting(value: string): string[] {
  return [...new Set(settingList(value))];
}

/** The defaults (the field's default value) that the list does not have, in the defaults' order. */
export function missingDefaults(patterns: readonly string[], defaults: readonly string[]): string[] {
  return defaults.filter((d) => !patterns.includes(d));
}

/** Restore defaults: the missing ones appended; the user's own patterns are kept, in place. */
export function restoreDefaults(patterns: readonly string[], defaults: readonly string[]): string[] {
  return [...patterns, ...missingDefaults(patterns, defaults)];
}

/** "Restore 1 default", "Restore 2 defaults". */
export function restoreLabel(n: number): string {
  return `Restore ${String(n)} ${n === 1 ? "default" : "defaults"}`;
}

export function withoutPattern(patterns: readonly string[], p: string): string[] {
  return patterns.filter((x) => x !== p);
}

/** The list with p added at the end; unchanged (the same array) when it is already there. */
export function withPattern(patterns: readonly string[], p: string): readonly string[] {
  return patterns.includes(p) ? patterns : [...patterns, p];
}

/**
 * The typed text as one pattern to add: trimmed; an error for what the GUI refuses before
 * the daemon sees it (empty, a comma: that separates patterns where a list is typed). The daemon's message for a comma, so both read the same.
 */
export function typedPattern(text: string): { pattern: string; error: string } {
  const pattern = text.trim();
  if (pattern === "") return { pattern, error: "" };
  if (pattern.includes(",")) return { pattern, error: `pattern ${JSON.stringify(pattern)} has a comma, which separates patterns` };
  return { pattern, error: "" };
}

/** "1 file", "212 files", "1,000+ files". */
export function fileCount(n: number, capped = false): string {
  return `${n.toLocaleString("en-US")}${capped ? "+" : ""} ${n === 1 && !capped ? "file" : "files"}`;
}

/** A pattern error from the daemon (InvalidArgument) as the user reads it: without "invalid argument: ". */
export function patternErrorText(message: string): string {
  return message.replace(/^invalid argument: /, "");
}
