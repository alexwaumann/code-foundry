/**
 * text/tabwriter as the daemon's commands print a table (minwidth 0, padding 2, spaces):
 * every column but a row's last padded to the widest cell in it, counted in characters.
 */
export function table(rows: string[][]): string {
  const widths: number[] = [];
  for (const r of rows) r.slice(0, -1).forEach((c, i) => (widths[i] = Math.max(widths[i] ?? 0, Array.from(c).length)));
  return rows.map((r) => r.map((c, i) => (i < r.length - 1 ? c + " ".repeat((widths[i] ?? 0) - Array.from(c).length + 2) : c)).join("")).join("\n");
}
