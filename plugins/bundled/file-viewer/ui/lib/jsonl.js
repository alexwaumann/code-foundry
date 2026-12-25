import { jsonText, parseJson, shown } from "./json.js";
import { columnOf, sortedOrder, toTsv } from "./table.js";
/** What a cell shows: a string without its quotes, a number as written, how much a list or an object holds. */
export function cellText(value) {
    if (value === undefined)
        return "";
    return value.kind === "string" ? JSON.parse(value.text) : shown(value);
}
/** The records of a file. The last line of a text that is not all of the file is left out, as it may be cut. */
export function readRecords(text, whole = true) {
    const lines = text.split("\n");
    if (lines.at(-1) === "" || !whole)
        lines.pop();
    const records = [];
    const names = new Map();
    let invalid = 0;
    lines.forEach((line, i) => {
        const raw = line.replace(/\r$/, "");
        if (raw.trim() === "")
            return;
        try {
            const value = parseJson(raw);
            if (value.kind === "object")
                for (const [key] of value.members)
                    if (!names.has(key))
                        names.set(key, names.size);
            records.push({ line: i + 1, raw, value, error: "", cells: null });
        }
        catch (e) {
            invalid++;
            records.push({ line: i + 1, raw, value: null, error: e instanceof Error ? e.message : String(e), cells: null });
        }
    });
    for (const record of records) {
        if (record.value?.kind !== "object")
            continue;
        const cells = new Array(names.size);
        // A key that is there twice: the last one, as JSON.parse has it.
        for (const [key, value] of record.value.members)
            cells[names.get(key)] = value;
        record.cells = cells;
    }
    const columns = [...names.keys()].map((name, i) => {
        const values = records.flatMap((record) => record.cells?.[i] ?? []);
        // Numeric where each value there is a number, also one that is a string.
        return { ...columnOf(name, values.map(cellText)), numeric: values.length > 0 && values.every((value) => value.kind === "number") };
    });
    return { columns, records, invalid };
}
function sortKey(value) {
    if (value === undefined || value.kind === "null")
        return null;
    if (value.kind === "number")
        return Number(value.text);
    return value.kind === "string" ? cellText(value) : jsonText(value);
}
/** The records in the order of a sort, as indexes. */
export function recordOrder({ records, columns }, sort) {
    return sortedOrder(records.length, sort && sort.column < columns.length ? sort : null, (row, column) => sortKey(records[row].cells?.[column]));
}
/** The records as tab-separated text in the order shown. A list or an object is its JSON, and a line that is no object is its text. */
export function recordsTsv(table, order) {
    const field = (value) => value === undefined ? "" : "members" in value ? jsonText(value) : cellText(value);
    return toTsv([table.columns.map((column) => column.name), ...order.map((row) => {
            const record = table.records[row];
            return record.cells ? Array.from(record.cells, field) : [record.raw];
        })]);
}
