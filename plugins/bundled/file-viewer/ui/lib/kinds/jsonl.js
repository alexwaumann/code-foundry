import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useEffect, useMemo, useState } from "react";
import { FileJson, TriangleAlert } from "@cf/icons";
import { useDraft } from "@cf/view";
import { opening, shown } from "../json.js";
import { cellText, readRecords, recordOrder, recordsTsv } from "../jsonl.js";
import { State } from "../states.js";
import { nextSort, plural } from "../table.js";
import { Grid } from "./grid.js";
import { Node } from "./json.js";
import { endsIn } from "./kind.js";
let last;
/** The file's records, read once for the body and the header. */
function recordsOf(content) {
    if (last?.content.text !== content.text || last.content.whole !== content.whole)
        last = { content, records: readRecords(content.text, content.whole) };
    return last.records;
}
/** A value in a column. */
function Cell({ value }) {
    if (value === undefined)
        return _jsx("span", { className: "empty", "aria-label": "empty", children: "\u2205" });
    if (value.kind === "boolean")
        return _jsx("span", { className: `json-${value.text}`, children: value.text });
    if (value.kind === "null" || "members" in value)
        return _jsx("span", { className: "json-size", children: shown(value) });
    return cellText(value);
}
/** A line drawn across the columns: one that is no JSON, or a value that is no object. */
function Across({ record }) {
    if (!record.value)
        return _jsxs("span", { className: "json-invalid", children: [_jsx(TriangleAlert, { "aria-label": "Not JSON" }), record.raw] });
    return _jsxs("span", { className: "json-size", children: [shown(record.value), " ", _jsx("span", { children: "members" in record.value ? "" : cellText(record.value) })] });
}
/** An open record: its tree, or why it is no JSON. */
function Opened({ record }) {
    // As deep as 80 rows allow, as the app opens a record.
    if (record.value)
        return _jsx("ul", { className: "json", children: _jsx(Node, { name: "", value: record.value, bare: true, opens: opening(record.value, Infinity, 80) }) });
    return _jsxs("div", { className: "json-error", children: [_jsxs("p", { children: ["Not JSON: ", record.error] }), _jsx("pre", { children: record.raw })] });
}
/** JSON Lines: a row for each line, a column for each key of the objects. A row opens into its tree. */
function RecordList({ content, onCopy }) {
    const table = recordsOf(content);
    const [sort, setSort] = useDraft("sort", null);
    const [open, setOpen] = useState(new Set());
    const order = useMemo(() => recordOrder(table, sort), [table, sort]);
    useEffect(() => { onCopy(() => recordsTsv(table, order)); return () => onCopy(null); }, [table, order, onCopy]);
    if (table.records.length === 0)
        return _jsx(State, { icon: FileJson, title: "No records", detail: "The file has no lines with JSON on them." });
    const record = (row) => table.records[row];
    return _jsx(Grid, { label: "Records", columns: table.columns, order: order, number: (row) => record(row).line, sort: sort, onSort: (column) => setSort((now) => nextSort(now, column)), cell: (row, column) => _jsx(Cell, { value: record(row).cells[column] }), across: (row) => record(row).cells ? null : _jsx(Across, { record: record(row) }), flagged: (row) => !record(row).value, text: (row) => record(row).cells?.map(cellText).join("\n") ?? record(row).raw, opening: {
            isOpen: (row) => open.has(record(row).line),
            toggle: (row) => setOpen((now) => {
                const next = new Set(now);
                if (!next.delete(record(row).line))
                    next.add(record(row).line);
                return next;
            }),
            render: (row) => _jsx(Opened, { record: record(row) }),
        } });
}
export const jsonl = {
    id: "jsonl", look: "Records", read: "text", shows: endsIn("jsonl", "ndjson"), Body: RecordList,
    meta: (content) => {
        const { records, invalid, columns } = recordsOf(content);
        return [plural(records.length, "record"), invalid && plural(invalid, "invalid line"), plural(columns.length, "field")].filter(Boolean).join(" · ");
    },
};
