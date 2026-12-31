import { useSyncExternalStore, type CSSProperties } from "react";
import { activeTheme } from "@/lib/theme";
import { DEFAULT_DARK, DEFAULT_LIGHT, themeById } from "@/themes";
import { contrast, flatten, parseHex, toHex } from "@/themes/color";

/**
 * A question that something other than the user asked (a guarded dialog) is drawn in the user's theme,
 * as every dialog is. What asked may be able to change the theme, though, and the user has to be able to
 * read what they answer: so where the theme in effect makes the answer unreadable, the question is drawn
 * in the app's default theme of the same scheme instead. Here, and not in components/ui/dialog.tsx,
 * because plugins' pages get that file whole (pagelib/ui.ts) and the window's theme is the app's.
 */

/** What the answer is read by: the slot on top, the slot under it, the least contrast that still reads. */
export const ANSWER_PAIRS: readonly (readonly [fg: string, bg: string, min: number])[] = [
  // The title, and the text buttons' labels.
  ["--cf-text", "--cf-surface-overlay", 4.5],
  // The question's text.
  ["--cf-text-muted", "--cf-surface-overlay", 3],
  // The main button's label, on the primary colour and on the destructive one.
  ["--cf-accent-foreground", "--cf-accent", 3],
  ["--cf-error-foreground", "--cf-error", 3],
  // A destructive text button, an error or warning line above the buttons.
  ["--cf-error-text", "--cf-surface-overlay", 3],
  ["--cf-warning-text", "--cf-surface-overlay", 3],
];

/**
 * Whether the answer reads in a theme whose slots `colour` gives (`#rrggbb` or `#rrggbbaa`, or null when it
 * cannot tell, which counts as unreadable). A tint is painted over what it sits on: the dialog over the canvas.
 */
export function answerReadable(colour: (slot: string) => string | null): boolean {
  const canvas = colour("--cf-canvas");
  if (!canvas) return false;
  // The window's background is opaque: what shows through a tint of it is not the dialog's business.
  const ground = toHex(parseHex(canvas).rgb);
  for (const [fg, bg, min] of ANSWER_PAIRS) {
    const top = colour(fg);
    const under = colour(bg);
    if (!top || !under) return false;
    const painted = flatten(under, ground);
    if (contrast(flatten(top, painted), painted) < min) return false;
  }
  return true;
}

/** A computed colour as a browser gives it (its rgb or rgba function) as `#rrggbbaa`; null for any other form. */
export function computedHex(colour: string): string | null {
  const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(colour.trim());
  if (!m) return null;
  const [r, g, b] = [m[1], m[2], m[3]].map((v) => Number(v) / 255) as [number, number, number];
  const a = m[4] === undefined ? 1 : m[4].endsWith("%") ? Number(m[4].slice(0, -1)) / 100 : Number(m[4]);
  return toHex([r, g, b]) + Math.round(Math.min(1, Math.max(0, a)) * 255).toString(16).padStart(2, "0");
}

let probe: HTMLElement | null = null;

/** A slot as the window resolves it now, read off a hidden element: whatever set it (the theme, a pin). */
function windowColour(slot: string): string | null {
  if (!probe?.isConnected) {
    probe = document.createElement("span");
    probe.hidden = true;
    probe.dataset.readableProbe = "";
    document.body.append(probe);
  }
  probe.style.color = `var(${slot})`;
  return computedHex(getComputedStyle(probe).color);
}

let known: { key: string; readable: boolean } | null = null;

/** Whether the window's theme keeps the answer readable; worked out again when the root's slots or scheme change. */
function readableNow(): boolean {
  const root = document.documentElement;
  const key = `${root.getAttribute("style") ?? ""}|${root.className}`;
  if (known?.key !== key) known = { key, readable: answerReadable(windowColour) };
  return known.readable;
}

/** The theme's slots are set on the root element (lib/theme.ts syncDocumentScheme), and so is its scheme. */
function onRootChange(cb: () => void): () => void {
  const watch = new MutationObserver(cb);
  watch.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class"] });
  return () => {
    watch.disconnect();
  };
}

const never = () => () => undefined;
const readable = () => true;

/** What a guarded DialogContent is given to draw in the default theme: ThemeScope's attributes, on the dialog itself. */
export interface ReadableScope {
  "data-theme-scope"?: string;
  "data-readable"?: "fallback";
  style?: CSSProperties;
  className?: string;
}

/**
 * For a guarded dialog's DialogContent: nothing while the theme keeps its answer readable; otherwise the
 * default theme of the window's scheme, set on the dialog as ThemeScope sets a preview's (index.css
 * declares the component colours on every `[data-theme-scope]`). It follows a change of theme while open.
 */
export function useReadableScope(guarded: boolean): ReadableScope {
  const reads = useSyncExternalStore(guarded ? onRootChange : never, guarded ? readableNow : readable);
  if (!guarded || reads) return {};
  const scheme = activeTheme().scheme;
  const theme = themeById.get(scheme === "light" ? DEFAULT_LIGHT : DEFAULT_DARK);
  if (!theme) return {};
  return { "data-theme-scope": "", "data-readable": "fallback", style: { ...theme.slots, colorScheme: theme.scheme }, className: theme.scheme };
}
