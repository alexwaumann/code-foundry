/**
 * Pure helpers behind the settings page (SettingsPage): a page's sections with their
 * fields and rows, the search across every page, and the keybindings page's buckets.
 */
import type { SettingFieldView, SettingPageView, SettingSectionView, SettingsSchemaView } from "@/api/settings";
import { formatChord } from "@/keys/chord";
import { enumOptionLabel } from "@/lib/models";
import { settingList, typedList } from "@/lib/settingList";
import { OWNED_KEYS } from "./ownedKeys";

/**
 * The settings nav's pages: the schema's in its order, with each of the GUI's own pages that the
 * schema lacks placed right after the GUI page before it, so Skills and Memory follow Plugins and
 * the schema's later pages (Ember, Advanced) stay after them. A GUI page that is also a schema page
 * (Plugins) is the schema's. Like the daemon's settings.open --page list (SettingsGUIPages).
 */
export function settingsPages(schemaPages: readonly SettingPageView[], guiPages: readonly SettingPageView[]): SettingPageView[] {
  const out = [...schemaPages];
  guiPages.forEach((g, i) => {
    if (out.some((p) => p.id === g.id)) return;
    const prev = i > 0 ? out.findIndex((p) => p.id === guiPages[i - 1]?.id) : -1;
    out.splice(prev >= 0 ? prev + 1 : out.length, 0, g);
  });
  return out;
}

/** An enum value's name: the schema's label (the model registry's "Opus 5.5"), else the value; "" is "no preference". */
export function enumLabel(f: SettingFieldView, v: string): string {
  return v === "" ? "Default" : enumOptionLabel(f, v);
}

/** An enum option that says what it does (the schema's enumDescriptions). */
export interface ExplainedOption {
  value: string;
  label: string;
  description: string;
  example: string;
}

/** A field's explained options; none when its options explain themselves. */
export function explainedOptions(f: SettingFieldView): ExplainedOption[] {
  if (f.enumDescriptions.length === 0) return [];
  return f.enumValues.map((value, i) => ({ value, label: enumLabel(f, value), description: f.enumDescriptions[i] ?? "", example: f.enumExamples[i] ?? "" }));
}

/** A value as the reset tooltip and the saved toast name it. */
export function displayValue(f: SettingFieldView, v: string): string {
  if (f.type === "keybinding") return v === "none" ? "unbound" : v ? formatChord(v) : "unbound";
  if (f.type === "enum") return enumLabel(f, v);
  return (f.type === "list" ? typedList(settingList(v)) : v) || "default";
}

/** A card's rows after the first are separated by a hairline. */
export function rowBorder(i: number): string | undefined {
  return i > 0 ? "border-t border-cf-border" : undefined;
}

/** The search box's words, lower-cased; none for an empty or blank query. */
export function queryWords(q: string): string[] {
  return q.toLowerCase().split(/\s+/).filter(Boolean);
}

const ownText = (f: SettingFieldView) => `${f.title} ${f.description} ${f.key}`.toLowerCase();
const optionText = (o: ExplainedOption) => `${o.label} ${o.description}`.toLowerCase();

/** Whether a field matches every word, in its title, description, key or explained options. No words match everything. */
export function matchField(f: SettingFieldView, words: readonly string[]): boolean {
  if (words.length === 0) return true;
  const hay = `${ownText(f)} ${explainedOptions(f).map(optionText).join(" ")}`;
  return words.every((w) => hay.includes(w));
}

/** The explained options a search found the field by: those with a word the field's own text lacks. */
export function matchedOptions(f: SettingFieldView, words: readonly string[]): ExplainedOption[] {
  const own = ownText(f);
  const rest = words.filter((w) => !own.includes(w));
  return explainedOptions(f).filter((o) => rest.some((w) => optionText(o).includes(w)));
}

/** Text cut into runs, `hit` where one of the words occurs (case-insensitive); overlapping words merge. */
export function highlightParts(text: string, words: readonly string[]): { text: string; hit: boolean }[] {
  if (!text) return [];
  const lower = text.toLowerCase();
  const marked = new Array<boolean>(text.length).fill(false);
  for (const w of words) {
    if (!w) continue;
    for (let i = lower.indexOf(w); i !== -1; i = lower.indexOf(w, i + 1)) marked.fill(true, i, i + w.length);
  }
  const out: { text: string; hit: boolean }[] = [];
  let start = 0;
  for (let i = 1; i <= text.length; i++) {
    if (i === text.length || marked[i] !== marked[start]) {
      out.push({ text: text.slice(start, i), hit: marked[start] ?? false });
      start = i;
    }
  }
  return out;
}

export interface SectionFields {
  section: SettingSectionView;
  fields: SettingFieldView[];
}

/**
 * A page's sections in order, each with its fields in display order; empty sections are
 * left out, and so are fields another field's editor owns (OWNED_KEYS).
 */
export function pageSections(schema: SettingsSchemaView, page: SettingPageView): SectionFields[] {
  return page.sections
    .map((section) => ({ section, fields: schema.fields.filter((f) => f.page === page.id && f.section === section.id && !OWNED_KEYS.has(f.key)) }))
    .filter((s) => s.fields.length > 0);
}

/**
 * A section's fields as the rows they render in: a field alone, or the run of fields
 * sharing a non-empty `row` (model and effort side by side).
 */
export function fieldRows(fields: readonly SettingFieldView[]): SettingFieldView[][] {
  const rows: SettingFieldView[][] = [];
  for (const f of fields) {
    const last = rows.at(-1);
    if (f.row && last?.[0]?.row === f.row) last.push(f);
    else rows.push([f]);
  }
  return rows;
}

export interface SearchHit {
  field: SettingFieldView;
  /** The field `field` depends on, when it has one. */
  parent: SettingFieldView | undefined;
  page: SettingPageView;
  section: SettingSectionView | undefined;
}

export interface SearchResult {
  /** Every match, in page then section order. */
  hits: SearchHit[];
  /** Matches per page id (every page has an entry). */
  counts: Readonly<Record<string, number>>;
}

/** The search across every page: the matching fields in display order and the count per page. A field its page hides now is still found (hiddenFields.ts). */
export function searchSettings(schema: SettingsSchemaView, words: readonly string[]): SearchResult {
  const hits: SearchHit[] = [];
  const counts: Record<string, number> = {};
  for (const page of schema.pages) {
    const sections = new Map(page.sections.map((s) => [s.id, s]));
    const fields = schema.fields.filter((f) => f.page === page.id && !OWNED_KEYS.has(f.key) && matchField(f, words));
    // Section order first (fields keep their order within one).
    const order = new Map(page.sections.map((s, i) => [s.id, i]));
    fields.sort((a, b) => (order.get(a.section) ?? Infinity) - (order.get(b.section) ?? Infinity));
    for (const field of fields) hits.push({ field, parent: schema.fields.find((f) => f.key === field.dependsOn), page, section: sections.get(field.section) });
    counts[page.id] = fields.length;
  }
  return { hits, counts };
}

/** A section of a page the GUI draws on its own (guiPages), found by the search: it opens the page at the section. */
export interface PageSectionHit {
  page: SettingPageView;
  section: SettingSectionView;
}

/**
 * The search across the GUI's own pages (Skills: no fields, so searchSettings never finds
 * it): every listed section whose page title, section title or description has every
 * word. Pages the schema has too are left out (their fields are found). Counts are added
 * to `counts` per page.
 */
export function searchGuiPages(pages: readonly SettingPageView[], schemaPageIds: ReadonlySet<string>, words: readonly string[]): { hits: PageSectionHit[]; counts: Record<string, number> } {
  const hits: PageSectionHit[] = [];
  const counts: Record<string, number> = {};
  if (words.length === 0) return { hits, counts };
  for (const page of pages) {
    if (schemaPageIds.has(page.id)) continue;
    const found = page.sections.filter((s) => {
      const hay = `${page.title} ${s.title} ${s.description} ${(s.keywords ?? []).join(" ")}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
    for (const section of found) hits.push({ page, section });
    counts[page.id] = found.length;
  }
  return { hits, counts };
}

/**
 * The search across rows and final sections the GUI adds to schema pages. A section
 * whose title, description or keywords have every word, unless one of
 * its fields matched already (the field's row is the better hit). Counts are per page.
 */
export function searchSectionRows(
  schema: SettingsSchemaView,
  rows: Readonly<Partial<Record<string, { description: string; keywords: readonly string[] }>>>,
  fieldHits: readonly SearchHit[],
  words: readonly string[],
  ends: Readonly<Partial<Record<string, SettingSectionView>>> = {},
): { hits: PageSectionHit[]; counts: Record<string, number> } {
  const hits: PageSectionHit[] = [];
  const counts: Record<string, number> = {};
  if (words.length === 0) return { hits, counts };
  for (const page of schema.pages) {
    const end = ends[page.id];
    for (const section of end ? [...page.sections, end] : page.sections) {
      const row = section === end ? end : rows[`${page.id}/${section.id}`];
      if (!row || fieldHits.some((h) => h.page.id === page.id && h.section?.id === section.id)) continue;
      // A page's single untitled section (Dictation) goes by the page's name.
      const hay = `${page.title} ${section.title} ${section.description} ${row.description} ${(row.keywords ?? []).join(" ")}`.toLowerCase();
      if (!words.every((w) => hay.includes(w))) continue;
      hits.push({ page, section: { ...section, description: row.description } });
      counts[page.id] = (counts[page.id] ?? 0) + 1;
    }
  }
  return { hits, counts };
}

/** A keybinding value that binds a chord: not "" (no default) and not "none" (unbound on purpose). */
export function isBound(value: string | undefined): boolean {
  return value !== undefined && value !== "" && value !== "none";
}

export interface KeybindingCategory {
  section: SettingSectionView;
  /** Shown as rows: the bound commands with Bound only on, else all of them. */
  shown: SettingFieldView[];
  /** Behind the category's "N more unbound" row (empty with Bound only off). */
  unbound: SettingFieldView[];
}

export interface KeybindingBuckets {
  /** Categories that get a card of their own. */
  categories: KeybindingCategory[];
  /** With Bound only on, the categories with nothing bound, folded into one "No shortcuts yet" card. */
  empty: { section: SettingSectionView; fields: SettingFieldView[] }[];
  bound: number;
  total: number;
}

/**
 * The keybindings page's cards from its sections (command categories), the keybinding
 * fields and the effective values. With `boundOnly`, a category shows its bound commands
 * and keeps the rest behind an expander; a category with none bound goes to `empty`.
 */
export function bucketKeybindings(
  sections: readonly SettingSectionView[],
  fields: readonly SettingFieldView[],
  values: Readonly<Record<string, string>>,
  boundOnly: boolean,
): KeybindingBuckets {
  const categories: KeybindingCategory[] = [];
  const empty: KeybindingBuckets["empty"] = [];
  let bound = 0;
  let total = 0;
  for (const section of sections) {
    const all = fields.filter((f) => f.type === "keybinding" && f.section === section.id);
    if (all.length === 0) continue;
    const on = all.filter((f) => isBound(values[f.key] ?? f.defaultValue));
    bound += on.length;
    total += all.length;
    if (!boundOnly) categories.push({ section, shown: all, unbound: [] });
    else if (on.length === 0) empty.push({ section, fields: all });
    else categories.push({ section, shown: on, unbound: all.filter((f) => !on.includes(f)) });
  }
  return { categories, empty, bound, total };
}

/**
 * A keybinding's refusal in the app's words. The daemon writes "cmd+w is already bound to
 * tab.close[, other.id]" (internal/store/settings/keybindings.go, for the CLI and
 * settings.toml, which use ids) and "cmd+k is reserved by the app" (internal/command/chord.go;
 * settings/validate.ts says the same); here the chord is glyphs and each command its title,
 * `titleOf(id)`, or its id when it has none: "⌘W is already bound to Close Tab". Any other
 * message is returned as it is.
 */
export function keybindingMessage(message: string, titleOf: (command: string) => string | undefined): string {
  const bound = /^(\S+) is already bound to (.+)$/.exec(message);
  if (bound) {
    const titles = (bound[2] ?? "").split(", ").map((id) => titleOf(id) || id);
    return `${formatChord(bound[1] ?? "")} is already bound to ${titles.join(", ")}`;
  }
  const reserved = /^(\S+) is reserved by the app$/.exec(message);
  if (reserved) return `${formatChord(reserved[1] ?? "")} is reserved by the app`;
  return message;
}
