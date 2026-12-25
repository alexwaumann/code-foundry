import { useEffect, useMemo } from "react";
import { Table } from "@cf/icons";
import { useDraft } from "@cf/view";
import { readTable } from "../csv.js";
import { State } from "../states.js";
import { columnOf, nextSort, numberOf, plural, sortedOrder, toTsv, type Sort } from "../table.js";
import { Grid } from "./grid.js";
import { endsIn, type BodyProps, type Kind } from "./kind.js";

let last: { path: string; text: string; table: ReturnType<typeof read> } | undefined;
const read = (path: string, text: string) => {
  const { head, rows } = readTable(path, text);
  return { head, rows, columns: head.map((name, i) => columnOf(name, rows.map((row) => row[i]))) };
};
/** The file as a table, read once for the body and the header. */
function tableOf(path: string, text: string) {
  if (last?.path !== path || last.text !== text) last = { path, text, table: read(path, text) };
  return last.table;
}

/** Comma or tab separated values. The first row names the columns, and a click on a name sorts by it. */
function Sheet({ file, content, onCopy }: BodyProps) {
  const { head, rows, columns } = useMemo(() => tableOf(file.path, content.text), [content.text, file.path]);
  const [sort, setSort] = useDraft<Sort | null>("sort", null);
  const order = useMemo(() => {
    const by = sort && sort.column < columns.length ? sort : null;
    return sortedOrder(rows.length, by, (row, column) => {
      const value = rows[row]![column] ?? "";
      return value === "" ? null : columns[column]!.numeric ? numberOf(value) : value;
    });
  }, [rows, columns, sort]);
  // What is copied is the table as it is shown.
  useEffect(() => { onCopy(() => toTsv([head, ...order.map((row) => rows[row]!)])); return () => onCopy(null); }, [head, rows, order, onCopy]);
  if (head.length === 0) return <State icon={Table} title="Empty file" detail="No header and no rows to show." />;
  return <Grid label="Rows" columns={columns} order={order} number={(row) => row + 1} sort={sort}
    onSort={(column) => setSort((now) => nextSort(now, column))}
    cell={(row, column) => rows[row]![column] || <span className="empty" aria-label="empty">∅</span>} text={(row) => rows[row]!.join("\n")} />;
}

export const table: Kind = {
  id: "table", look: "Table", read: "text", shows: endsIn("csv", "tsv"), Body: Sheet,
  meta: ({ text }, file) => {
    const { head, rows } = tableOf(file.path, text);
    return `${plural(rows.length, "row")} · ${plural(head.length, "column")}`;
  },
};
