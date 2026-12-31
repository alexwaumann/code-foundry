/**
 * A plugin's pick (picker.show, components/palette/PluginPicker.tsx): its rows as the daemon
 * checked them, and the ones a query keeps, ranked as Go to Thread ranks names.
 */
import { nameMatch } from "./gotoThread";
import { threadScore } from "./tagCandidates";

/** One row of a pick: pageapi.PickerItem, its absent text "". `disabled` says why it cannot be picked now. */
export interface PickerRow {
  id: string;
  name: string;
  icon: string;
  detail: string;
  group: string;
  disabled: string;
}

const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** The rows of a pick's `items` param, null when it is not a list of rows with an id and a name. */
export function parsePickerItems(json: string | undefined): PickerRow[] | null {
  let raw: unknown;
  try {
    raw = JSON.parse(json ?? "");
  } catch {
    return null;
  }
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const rows: PickerRow[] = [];
  for (const r of raw as unknown[]) {
    if (typeof r !== "object" || r === null) return null;
    const o = r as Record<string, unknown>;
    const row = { id: text(o.id), name: text(o.name), icon: text(o.icon), detail: text(o.detail), group: text(o.group), disabled: text(o.disabled) };
    if (row.id === "" || row.name === "") return null;
    rows.push(row);
  }
  return rows;
}

/** A row the query keeps, and what of its name to emphasize. */
export interface PickerHit {
  row: PickerRow;
  match: readonly [number, number] | null;
}

/**
 * The rows that `query` keeps: those whose name matches it, as Go to Thread ranks names (whole,
 * start, a word's start, anywhere), then those whose muted text or group has a word that starts with it. Rows without a
 * group come first, then each group in the order the rows first name it, so that a group's rows
 * are one run under its title; within that, the best match first, else the order given.
 */
export function pickerHits(rows: readonly PickerRow[], query: string): PickerHit[] {
  const q = query.trim().toLowerCase();
  const groups = new Map<string, number>([["", 0]]);
  for (const r of rows) if (!groups.has(r.group)) groups.set(r.group, groups.size);
  return rows
    .flatMap((row, at) => {
      const score = q === "" ? 1 : threadScore(row.name, q) || (threadScore(row.detail, q) >= 3 || threadScore(row.group, q) >= 3 ? 1 : 0);
      return score === 0 ? [] : [{ row, at, score, group: groups.get(row.group) ?? 0 }];
    })
    .sort((a, b) => a.group - b.group || b.score - a.score || a.at - b.at)
    .map(({ row }) => ({ row, match: nameMatch(row.name, q) }));
}
