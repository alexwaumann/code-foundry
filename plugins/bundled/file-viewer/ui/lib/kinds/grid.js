import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { ArrowDown, ArrowUp, ArrowUpDown } from "@cf/icons";
import { VirtualList } from "@cf/view";
import { MAX_COLUMN_CH } from "../table.js";
/** A table that scrolls with the page: a header that stays, whose names sort the rows, and a
 * column of numbers that stays at the left. */
export function Grid({ label, columns, order, number, cell, text, across, flagged, sort, onSort, opening }) {
    // As the app's grid: the numbers as wide as the last one, and a column wide enough for its
    // values and for its name with the sort arrow beside it, a character more, with its padding and
    // border (12 + 12 + 1).
    const digits = Math.max(2, String(order.reduce((most, row) => Math.max(most, number(row)), 0)).length);
    const template = [`calc(${digits}ch + 20px)`, ...columns.map((column, i) => `calc(${Math.min(MAX_COLUMN_CH, Math.max(column.width, (column.name || `column ${i + 1}`).length + 2)) + 1}ch + 25px)`)].join(" ");
    const keys = order.map(String);
    const row = (row) => {
        const whole = across?.(row);
        const line = _jsxs("div", { className: "grid-row", style: { gridTemplateColumns: template }, "data-flagged": flagged?.(row) || undefined, children: [_jsx("span", { className: "number", children: number(row) }), whole != null ? _jsx("span", { className: "across", children: whole })
                    : columns.map((column, i) => _jsx("span", { className: column.numeric ? "numeric" : undefined, children: cell(row, i) }, i))] });
        if (!opening)
            return line;
        const open = opening.isOpen(row);
        const toggle = (e) => {
            if (e.key !== "Enter" && e.key !== " ")
                return;
            e.preventDefault();
            opening.toggle(row);
        };
        return _jsxs("div", { className: "grid-record", children: [_jsx("div", { role: "button", tabIndex: 0, "aria-expanded": open, onClick: () => opening.toggle(row), onKeyDown: toggle, children: line }), open && _jsx("div", { className: "grid-opened", children: opening.render(row) })] });
    };
    return _jsxs("div", { className: "grid-table", role: "table", "aria-label": label, children: [_jsx("div", { className: "grid-head", role: "row", children: _jsxs("div", { className: "grid-row", style: { gridTemplateColumns: template }, children: [_jsx("span", { className: "number" }), columns.map((column, i) => {
                            const sorted = sort?.column === i ? sort.descending ? "descending" : "ascending" : "none";
                            const Icon = sorted === "ascending" ? ArrowUp : sorted === "descending" ? ArrowDown : ArrowUpDown;
                            return _jsx("span", { role: "columnheader", "aria-sort": sorted, children: _jsxs("button", { type: "button", className: column.numeric ? "numeric" : undefined, onClick: () => onSort(i), children: [_jsx("span", { className: column.name ? undefined : "unnamed", children: column.name || `column ${i + 1}` }), _jsx(Icon, { "data-sorted": sorted !== "none" || undefined })] }) }, i);
                        })] }) }), _jsx(VirtualList, { label: "Rows", items: keys, estimateSize: 29, getText: (key) => text(Number(key)), renderItem: (key) => row(Number(key)) })] });
}
