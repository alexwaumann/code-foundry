import { jsx as _jsx } from "react/jsx-runtime";
import { useEffect, useMemo } from "react";
import { Table } from "@cf/icons";
import { useDraft } from "@cf/view";
import { readTable } from "../csv.js";
import { State } from "../states.js";
import { columnOf, nextSort, numberOf, plural, sortedOrder, toTsv } from "../table.js";
import { Grid } from "./grid.js";
import { endsIn } from "./kind.js";
let last;
const read = (path, text) => {
    const { head, rows } = readTable(path, text);
    return { head, rows, columns: head.map((name, i) => columnOf(name, rows.map((row) => row[i]))) };
};
/** The file as a table, read once for the body and the header. */
function tableOf(path, text) {
    if (last?.path !== path || last.text !== text)
        last = { path, text, table: read(path, text) };
    return last.table;
}
/** Comma or tab separated values. The first row names the columns, and a click on a name sorts by it. */
function Sheet({ file, content, onCopy }) {
    const { head, rows, columns } = useMemo(() => tableOf(file.path, content.text), [content.text, file.path]);
    const [sort, setSort] = useDraft("sort", null);
    const order = useMemo(() => {
        const by = sort && sort.column < columns.length ? sort : null;
        return sortedOrder(rows.length, by, (row, column) => {
            const value = rows[row][column] ?? "";
            return value === "" ? null : columns[column].numeric ? numberOf(value) : value;
        });
    }, [rows, columns, sort]);
    // What is copied is the table as it is shown.
    useEffect(() => { onCopy(() => toTsv([head, ...order.map((row) => rows[row])])); return () => onCopy(null); }, [head, rows, order, onCopy]);
    if (head.length === 0)
        return _jsx(State, { icon: Table, title: "Empty file", detail: "No header and no rows to show." });
    return _jsx(Grid, { label: "Rows", columns: columns, order: order, number: (row) => row + 1, sort: sort, onSort: (column) => setSort((now) => nextSort(now, column)), cell: (row, column) => rows[row][column] || _jsx("span", { className: "empty", "aria-label": "empty", children: "\u2205" }), text: (row) => rows[row].join("\n") });
}
export const table = {
    id: "table", look: "Table", read: "text", shows: endsIn("csv", "tsv"), Body: Sheet,
    meta: ({ text }, file) => {
        const { head, rows } = tableOf(file.path, text);
        return `${plural(rows.length, "row")} · ${plural(head.length, "column")}`;
    },
};
