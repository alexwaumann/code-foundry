import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useMemo } from "react";
import { VirtualList } from "@cf/view";
import { readTable } from "../csv.js";
import { endsIn } from "./kind.js";
/** Comma or tab separated values. The first row names the columns. */
function Grid({ file, content }) {
    const { head, rows, keys, columns } = useMemo(() => {
        const { head, rows } = readTable(file.path, content.text);
        // Wide enough for what the first rows hold.
        const widths = head.map((name, i) => Math.min(40, rows.slice(0, 200).reduce((most, row) => Math.max(most, row[i]?.length ?? 0), name.length)));
        return { head, rows, keys: rows.map((_, i) => String(i)), columns: ["6ch", ...widths.map((w) => `${w + 3}ch`)].join(" ") };
    }, [content.text, file.path]);
    const line = (number, cells) => _jsxs("div", { className: "grid-row", style: { gridTemplateColumns: columns }, children: [_jsx("span", { className: "number", children: number }), head.map((_, i) => _jsx("span", { children: cells[i] }, i))] });
    return _jsxs("div", { className: "grid-table", children: [_jsx("div", { className: "grid-head", children: line("", head) }), _jsx(VirtualList, { label: "Rows", items: keys, estimateSize: 28, getText: (_, i) => rows[i].join("\n"), renderItem: (_, i) => line(String(i + 1), rows[i]) })] });
}
export const table = { id: "table", look: "Table", read: "text", shows: endsIn("csv", "tsv"), Body: Grid };
