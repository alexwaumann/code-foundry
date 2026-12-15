/**
 * The Shiki theme Code Foundry's code is drawn with, from any source of colours: the app's
 * themes give hex values (lib/codeTheme.ts), a plugin page gives the custom properties the
 * host sets on it (pagelib/code/pageTheme.ts). One mapping, so both look the same. No store
 * and no DOM: the page library loads it.
 */
import type { ThemeRegistration } from "@pierre/diffs";

type Syn = "--syn-fg" | "--syn-kw" | "--syn-fn" | "--syn-type" | "--syn-str" | "--syn-com" | "--syn-num";

/**
 * TextMate scopes to the syntax variable they take, the lowlight classes' mapping in
 * thread.css (keyword, title/function, type, string, comment, number) in scope terms.
 * Shiki picks the most specific matching selector, so `keyword.operator` stays plain while
 * `keyword` is coloured.
 */
const SCOPES: readonly (readonly [Syn, readonly string[], string?])[] = [
  ["--syn-fg", ["variable", "punctuation", "meta.embedded", "keyword.operator", "variable.parameter", "support.variable"]],
  ["--syn-com", ["comment", "punctuation.definition.comment", "string.comment"], "italic"],
  ["--syn-kw", ["keyword", "storage", "storage.type", "storage.modifier", "keyword.control", "keyword.operator.expression", "keyword.operator.new", "markup.heading", "entity.name.section"]],
  ["--syn-fn", ["entity.name.function", "support.function", "meta.function-call.generic", "entity.other.attribute-name", "markup.bold"]],
  ["--syn-type", ["entity.name.type", "entity.name.class", "entity.name.tag", "support.type", "support.class", "entity.other.inherited-class"]],
  ["--syn-str", ["string", "punctuation.definition.string", "string.regexp", "markup.raw", "markup.inline.raw", "markup.inserted"]],
  ["--syn-num", ["constant.numeric", "constant.language", "constant.character", "constant.other", "support.constant", "markup.list"]],
];

/** The theme called `name`, each colour read from `colour` by its slot; `optional` slots fall back to the text colour. */
export function shikiTheme(name: string, scheme: "dark" | "light", colour: (slot: string) => string, optional: (slot: string) => string | undefined = colour): ThemeRegistration {
  const fg = colour("--syn-fg");
  const bg = colour("--cf-surface");
  return {
    name,
    type: scheme,
    fg,
    bg,
    colors: {
      "editor.background": bg,
      "editor.foreground": fg,
      // Read by the library as the diff's base colours (getHighlighterThemeStyles): it mixes
      // the line tints, bars and markers (the striped deleted one) from them. The diff
      // surface slots, which are the diff colours unless a theme overrides them.
      "gitDecoration.addedResourceForeground": colour("--cf-diff-addition-surface"),
      "gitDecoration.deletedResourceForeground": colour("--cf-diff-deletion-surface"),
      "gitDecoration.modifiedResourceForeground": colour("--cf-info"),
      // The editor's own colours (a File tab that edits). Left unset the library draws a
      // pale box around the active line (a mix of bg and fg) and orange find matches. A
      // line highlight background, whatever its colour, is what asks it for a soft tint of
      // the info colour instead; the box goes with the border.
      "editor.lineHighlightBackground": bg,
      "editor.lineHighlightBorder": "transparent",
      "editorCursor.foreground": fg,
      "editor.selectionBackground": optional("--cf-selection") ?? fg,
      "editor.findMatchBackground": optional("--cf-selection") ?? fg,
      "editor.findMatchHighlightBackground": optional("--cf-accent-surface") ?? fg,
    },
    tokenColors: SCOPES.map(([slot, scope, fontStyle]) => ({
      scope: [...scope],
      settings: { foreground: colour(slot), ...(fontStyle ? { fontStyle } : {}) },
    })),
  };
}
