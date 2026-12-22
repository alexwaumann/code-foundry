/**
 * The frame stylesheet, as the daemon serves it (internal/theme/frame.go,
 * docs/notes/theme-css-route.md): UiService.PublishTheme keeps the last theme, and
 * GET /cf/v1/theme.css and /cf/v1/theme.json write it out, the GitHub defaults before anything
 * is published. Reads the daemon's committed frame.css and frame-defaults.json, so a page
 * in the mock's HTML preview paints as it would against the daemon.
 */
import { readFileSync } from "node:fs";
import { goQuote } from "./invoke";

export interface MockFrame {
  id: string;
  scheme: string;
  vars: Record<string, string>;
}

const read = (name: string) => readFileSync(new URL(`../../../internal/theme/${name}`, import.meta.url), "utf8");
const frameCss = read("frame.css");
const defaults = JSON.parse(read("frame-defaults.json")) as Record<"dark" | "light", MockFrame>;

let published: MockFrame | null = null;

/** Every slot name, as the daemon reads them from the defaults (internal/theme SlotNames). */
const slotNames = Object.keys(defaults.dark.vars).sort();

/** theme.IsSlot: one of the GUI's slots. */
export function isThemeSlot(name: string): boolean {
  return slotNames.includes(name);
}

/**
 * Why the daemon would refuse f (Frame.Check's slot-set rule: exactly every slot), or null.
 * The id, scheme and value checks are the daemon's tests' job; the mock only mirrors the
 * rule a GUI change could break.
 */
export function mockThemeProblem(f: MockFrame): string | null {
  // Frame.Check's order: the id, the scheme, the count, each name and value, then the set.
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(f.id)) return `theme id ${goQuote(f.id)}: want lowercase letters, digits and dashes`;
  if (f.scheme !== "dark" && f.scheme !== "light") return `unknown scheme ${goQuote(f.scheme)}`;
  const names = Object.keys(f.vars).sort();
  if (names.length === 0) return "no vars";
  if (names.length > 512) return `${String(names.length)} vars; at most 512`;
  for (const n of names) {
    if (!/^--(cf|terminal|syn|sh)-[a-z0-9-]{1,64}$/.test(n)) return `var ${goQuote(n)}: want --cf-*, --terminal-*, --syn-* or --sh-*`;
    const v = f.vars[n] ?? "";
    if (!/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(v)) return `var ${n}: ${goQuote(v)} is not #rrggbb or #rrggbbaa`;
  }
  const missing = slotNames.filter((n) => !(n in f.vars));
  const unknown = Object.keys(f.vars)
    .filter((n) => !slotNames.includes(n))
    .sort();
  const parts = [
    ...(missing.length ? [`missing ${String(missing.length)} of the ${String(slotNames.length)} slots: ${missing.join(", ")}`] : []),
    ...(unknown.length ? [`${String(unknown.length)} unknown: ${unknown.join(", ")}`] : []),
  ];
  return parts.length ? `a theme publishes every slot the GUI resolves, exactly: ${parts.join("; ")}` : null;
}

/** Makes f the served theme; throws (the daemon's InvalidArgument) and keeps the last one when f is refused. */
export function publishMockTheme(f: MockFrame): void {
  const problem = mockThemeProblem(f);
  if (problem) throw new Error(problem);
  published = { id: f.id, scheme: f.scheme, vars: { ...f.vars } };
}

/** POST /__mock/reset: nothing published, as at the daemon's start. */
export function resetMockTheme(): void {
  published = null;
}

const root = (f: MockFrame, indent = "") =>
  `${indent}:root {\n${indent}  color-scheme: ${f.scheme};\n` +
  Object.keys(f.vars)
    .sort()
    .map((k) => `${indent}  ${k}: ${f.vars[k] ?? ""};\n`)
    .join("") +
  `${indent}}\n`;

/** The paint tag (internal/preview paintTag): the published theme's scheme over the app's surface, else "light dark" and Canvas. */
export function mockPaintTag(): string {
  return published
    ? `<meta name="color-scheme" content="${published.scheme}"><style>:where(html){--cf-page-canvas:transparent}</style>`
    : `<meta name="color-scheme" content="light dark"><style>:where(html){background-color:var(--cf-surface, Canvas)}</style>`;
}

/** html with tag as the first thing in its head (after <head>, else <html>, else the doctype, else first). */
export function insertInHead(html: string, tag: string): string {
  for (const re of [/<head(?:\s[^>]*)?>/i, /<html(?:\s[^>]*)?>/i, /^\s*<!doctype[^>]*>/i]) {
    const m = re.exec(html);
    if (m) return html.slice(0, m.index + m[0].length) + tag + html.slice(m.index + m[0].length);
  }
  return tag + html;
}

/** UiService.GetTheme and /cf/v1/theme.json's body: the published theme, else GitHub Dark with published false. */
export function mockThemeJson(): MockFrame & { published: boolean } {
  const f = published ?? defaults.dark;
  return { id: f.id, scheme: f.scheme, vars: f.vars, published: published !== null };
}

/** GET /cf/v1/theme.css (?scheme=dark or light pins it, Live.PinnedCSS) or /cf/v1/theme.json; undefined for any other path (a 404). */
export function themeRoute(address: string, scheme: string | null = null): { type: string; body: string } | undefined {
  // The addresses from before there was a version in them serve the same.
  const pathname = address.replace(/^\/cf\/theme\./, "/cf/v1/theme.");
  if (pathname === "/cf/v1/theme.css" && (scheme === "dark" || scheme === "light")) {
    const head =
      published?.scheme === scheme
        ? `/* Code Foundry theme: ${published.id} (${published.scheme}), published by the GUI, pinned to ${scheme}. */\n` + root(published)
        : `/* Code Foundry theme: ${defaults[scheme].id}, the ${scheme} default, pinned. */\n` + root(defaults[scheme]);
    const other = `@media not (prefers-color-scheme: ${scheme}) {\n  :where(html) {\n    --cf-page-canvas: initial;\n  }\n}\n`;
    return { type: "text/css; charset=utf-8", body: head + frameCss + other };
  }
  if (pathname === "/cf/v1/theme.css") {
    const head = published
      ? `/* Code Foundry theme: ${published.id} (${published.scheme}), published by the GUI. */\n` + root(published)
      : "/* Code Foundry theme: nothing published yet; the defaults follow the system. */\n" +
        root(defaults.dark) +
        "@media (prefers-color-scheme: light) {\n" +
        root(defaults.light, "  ") +
        "}\n";
    return { type: "text/css; charset=utf-8", body: head + frameCss };
  }
  if (pathname === "/cf/v1/theme.json") {
    // encoding/json writes a map's keys sorted.
    const j = mockThemeJson();
    const vars = Object.fromEntries(Object.entries(j.vars).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    return { type: "application/json; charset=utf-8", body: JSON.stringify({ ...j, vars }) + "\n" };
  }
  return undefined;
}
