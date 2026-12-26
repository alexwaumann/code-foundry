/** A header pressed again goes from ascending to descending, then back to the file's order. */
export function nextSort(sort, column) {
    if (sort?.column !== column)
        return { column, descending: false };
    return sort.descending ? null : { column, descending: true };
}
const NUMBER = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/;
const GROUPED = /^[-+]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/;
/** A cell's number: `42`, `-3.5`, `1e6`, `1,280.00`. Null for one that is none. */
export function numberOf(text) {
    const trimmed = text.trim();
    if (NUMBER.test(trimmed))
        return Number(trimmed);
    if (GROUPED.test(trimmed))
        return Number(trimmed.replace(/,/g, ""));
    return null;
}
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
/** The rows in the order of a sort, as indexes. Empty cells go last either way, and equal ones keep the file's order. */
export function sortedOrder(count, sort, key) {
    const order = Array.from({ length: count }, (_, i) => i);
    if (!sort)
        return order;
    const keys = order.map((row) => key(row, sort.column));
    const sign = sort.descending ? -1 : 1;
    return order.sort((a, b) => {
        const x = keys[a], y = keys[b];
        if (x === null || y === null)
            return x === y ? a - b : x === null ? 1 : -1;
        const by = typeof x === "number" && typeof y === "number" ? x - y
            : typeof x === "number" ? -1 : typeof y === "number" ? 1 : collator.compare(x, y);
        return by === 0 ? a - b : by * sign;
    });
}
/** Rows as tab-separated text, as a spreadsheet takes it: a field with a tab, a line break or a quote is quoted. */
export function toTsv(rows) {
    let out = "";
    for (const row of rows)
        out += row.map((field) => /[\t\n\r"]/.test(field) ? `"${field.replace(/"/g, '""')}"` : field).join("\t") + "\n";
    return out;
}
/** "1 row", "10,234 rows". */
export const plural = (n, one) => `${n.toLocaleString("en-US")} ${n === 1 ? one : one + "s"}`;
/** The widest a column grows, in characters, as in the app's grid; longer values are cut. */
export const MAX_COLUMN_CH = 48;
/** A column for its values: numeric when each one there is a number, as wide as the first rows need. */
export function columnOf(name, values, isNumber = (value) => numberOf(value) !== null) {
    const there = values.filter((value) => !!value);
    const width = there.slice(0, 200).reduce((most, value) => Math.max(most, value.length), name.length);
    return { name, numeric: there.length > 0 && there.every(isNumber), width: Math.min(MAX_COLUMN_CH, Math.max(3, width)) };
}
