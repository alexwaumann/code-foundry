import { useMemo } from "react";
import { VirtualList } from "@cf/view";
import { readTable } from "../csv.js";
import { endsIn, type BodyProps, type Kind } from "./kind.js";

/** Comma or tab separated values. The first row names the columns. */
function Grid({ file, content }: BodyProps) {
  const { head, rows, keys, columns } = useMemo(() => {
    const { head, rows } = readTable(file.path, content.text);
    // Wide enough for what the first rows hold.
    const widths = head.map((name, i) => Math.min(40, rows.slice(0, 200).reduce((most, row) => Math.max(most, row[i]?.length ?? 0), name.length)));
    return { head, rows, keys: rows.map((_, i) => String(i)), columns: ["6ch", ...widths.map((w) => `${w + 3}ch`)].join(" ") };
  }, [content.text, file.path]);
  const line = (number: string, cells: readonly string[]) => <div className="grid-row" style={{ gridTemplateColumns: columns }}>
    <span className="number">{number}</span>{head.map((_, i) => <span key={i}>{cells[i]}</span>)}
  </div>;
  return <div className="grid-table">
    <div className="grid-head">{line("", head)}</div>
    <VirtualList label="Rows" items={keys} estimateSize={28} getText={(_, i) => rows[i]!.join("\n")} renderItem={(_, i) => line(String(i + 1), rows[i]!)} />
  </div>;
}

export const table: Kind = { id: "table", look: "Table", read: "text", shows: endsIn("csv", "tsv"), Body: Grid };
