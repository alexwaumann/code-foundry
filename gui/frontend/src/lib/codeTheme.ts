/**
 * The bridge from the app's themes to @pierre/diffs (docs/notes/file-viewer-2-code-foundation.md).
 * The library highlights with Shiki, so each app theme becomes a Shiki theme built from the
 * theme's resolved slots (`theme.slots`): the surface as the editor background, the seven
 * syntax slots thread.css paints with (`--syn-*`) on TextMate scopes, and the diff slots as
 * the diff's added and deleted (modified stays the info colour it was). Code in a diff or a
 * file then reads like the thread's own fenced blocks (lib/highlight.ts) in every theme. A
 * theme is registered on first use, under `cf-<id>`; nothing is shipped as theme JSON.
 */
import { useMemo } from "react";
import { registerCustomTheme, type ThemeRegistration } from "@pierre/diffs";
import type { Theme } from "@/themes";
import { shikiTheme } from "./codeScopes";
import { useActiveTheme } from "./theme";

/** The library's theme name for an app theme. */
export function codeThemeName(id: string): string {
  return `cf-${id}`;
}

function hex(theme: Theme, name: string): string {
  const v = theme.slots[name];
  if (!v || !/^#[0-9a-f]{6}$/i.test(v)) throw new Error(`theme ${theme.id} has no ${name}`);
  return v;
}

/** The Shiki theme for an app theme (pure: the catalog's hex values, no DOM). */
export function codeThemeOf(theme: Theme): ThemeRegistration {
  return shikiTheme(codeThemeName(theme.id), theme.scheme, (slot) => hex(theme, slot), (slot) => theme.slots[slot]);
}

const names = new WeakMap<Theme, string>();
const byContent = new Map<string, string>();
const versions = new Map<string, number>();

/**
 * Registers the theme with the library once per set of colours; returns its name. The
 * library keeps the first theme registered under a name, so a theme whose colours change
 * under the same id (a saved user theme) is registered again as `cf-<id>.<n>`.
 */
export function ensureCodeTheme(theme: Theme): string {
  const known = names.get(theme);
  if (known) return known;
  const t = codeThemeOf(theme);
  const key = `${theme.id}\n${JSON.stringify(t)}`;
  let name = byContent.get(key);
  if (!name) {
    const n = versions.get(theme.id) ?? 0;
    versions.set(theme.id, n + 1);
    const base = codeThemeName(theme.id);
    name = n === 0 ? base : `${base}.${String(n)}`;
    byContent.set(key, name);
    const named = { ...t, name };
    registerCustomTheme(name, () => Promise.resolve(named));
  }
  names.set(theme, name);
  return name;
}

export interface CodeThemeOptions {
  theme: string;
  themeType: "dark" | "light";
}

/** The library's theme options for the active app theme; changes (and re-renders) with it. */
export function useCodeTheme(): CodeThemeOptions {
  const theme = useActiveTheme();
  return useMemo(() => ({ theme: ensureCodeTheme(theme), themeType: theme.scheme }), [theme]);
}
