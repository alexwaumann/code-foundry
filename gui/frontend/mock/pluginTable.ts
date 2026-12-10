/**
 * Plugin tables in the mock daemon (docs/notes/plugin-table.md): a sort applied to a view's
 * table as the hello demo's Runs tab does it (plugins/examples/hello/builds.go: by the
 * column's cells, ties by the row's key, both in the asked direction) or a custom view's
 * (fuzzControl's `view:<json>`).
 */

type Node = Record<string, unknown> & { key: string };
type Dir = "asc" | "desc";

interface Column {
  key: string;
  label?: string;
  sortable?: boolean;
  sortFirst?: string;
}

interface Row {
  key: string;
  cells?: Record<string, unknown>;
  action?: unknown;
  actions?: unknown[];
  menu?: unknown;
}

interface TableShape {
  columns: Column[];
  rows?: Row[];
  groups?: { rows: Row[] }[];
  sort?: { column: string; dir: Dir };
}

/** A cell's sort key: a duration's ms, else its text ("—" and empty sort first). */
function cellKey(cell: unknown): number | string {
  if (cell === undefined) return "";
  if (typeof cell === "string") return cell;
  const c = cell as { value?: unknown; text?: string; spans?: { text?: string; duration?: { ms: number } }[] };
  if (c.value !== undefined) return cellKey(c.value);
  const spans = c.spans ?? [];
  const d = spans.find((s) => s.duration);
  if (d?.duration) return d.duration.ms;
  return c.text ?? spans.map((s) => s.text ?? "").join("");
}

const collator = new Intl.Collator("en", { numeric: true });

function compareKeys(a: number | string, b: number | string): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "number") return 1;
  if (typeof b === "number") return -1;
  return collator.compare(a, b);
}

/** Sorts `node`'s table in place by `column`, as the demo plugin does, and marks the sort. */
export function sortTable(node: Node, column: string, dir: Dir): void {
  const t = node.table as TableShape | undefined;
  if (!t) return;
  const by = (a: Row, b: Row) => {
    const c = compareKeys(cellKey(a.cells?.[column]), cellKey(b.cells?.[column])) || collator.compare(a.key, b.key);
    return dir === "desc" ? -c : c;
  };
  if (t.groups) for (const g of t.groups) g.rows.sort(by);
  else t.rows?.sort(by);
  t.sort = { column, dir };
}
