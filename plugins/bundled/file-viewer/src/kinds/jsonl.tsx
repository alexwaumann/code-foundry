import { useEffect, useMemo, useState } from "react";
import { FileJson, TriangleAlert } from "@cf/icons";
import { useDraft } from "@cf/view";
import { opening, shown, type Json } from "../json.js";
import { cellText, readRecords, recordOrder, recordsTsv, type JsonRecord, type Records } from "../jsonl.js";
import { State } from "../states.js";
import { nextSort, plural, type Sort } from "../table.js";
import { Grid } from "./grid.js";
import { Node } from "./json.js";
import { endsIn, type BodyProps, type Content, type Kind } from "./kind.js";

let last: { content: Content; records: Records } | undefined;
/** The file's records, read once for the body and the header. */
function recordsOf(content: Content) {
  if (last?.content.text !== content.text || last.content.whole !== content.whole) last = { content, records: readRecords(content.text, content.whole) };
  return last.records;
}

/** A value in a column. */
function Cell({ value }: { value: Json | undefined }) {
  if (value === undefined) return <span className="empty" aria-label="empty">∅</span>;
  if (value.kind === "boolean") return <span className={`json-${value.text}`}>{value.text}</span>;
  if (value.kind === "null" || "members" in value) return <span className="json-size">{shown(value)}</span>;
  return cellText(value);
}

/** A line drawn across the columns: one that is no JSON, or a value that is no object. */
function Across({ record }: { record: JsonRecord }) {
  if (!record.value) return <span className="json-invalid"><TriangleAlert aria-label="Not JSON" />{record.raw}</span>;
  return <span className="json-size">{shown(record.value)} <span>{"members" in record.value ? "" : cellText(record.value)}</span></span>;
}

/** An open record: its tree, or why it is no JSON. */
function Opened({ record }: { record: JsonRecord }) {
  // As deep as 80 rows allow, as the app opens a record.
  if (record.value) return <ul className="json"><Node name="" value={record.value} bare opens={opening(record.value, Infinity, 80)} /></ul>;
  return <div className="json-error"><p>Not JSON: {record.error}</p><pre>{record.raw}</pre></div>;
}

/** JSON Lines: a row for each line, a column for each key of the objects. A row opens into its tree. */
function RecordList({ content, onCopy }: BodyProps) {
  const table = recordsOf(content);
  const [sort, setSort] = useDraft<Sort | null>("sort", null);
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const order = useMemo(() => recordOrder(table, sort), [table, sort]);
  useEffect(() => { onCopy(() => recordsTsv(table, order)); return () => onCopy(null); }, [table, order, onCopy]);
  if (table.records.length === 0) return <State icon={FileJson} title="No records" detail="The file has no lines with JSON on them." />;
  const record = (row: number) => table.records[row]!;
  return <Grid label="Records" columns={table.columns} order={order} number={(row) => record(row).line} sort={sort}
    onSort={(column) => setSort((now) => nextSort(now, column))}
    cell={(row, column) => <Cell value={record(row).cells![column]} />}
    across={(row) => record(row).cells ? null : <Across record={record(row)} />}
    flagged={(row) => !record(row).value}
    text={(row) => record(row).cells?.map(cellText).join("\n") ?? record(row).raw}
    opening={{
      isOpen: (row) => open.has(record(row).line),
      toggle: (row) => setOpen((now) => {
        const next = new Set(now);
        if (!next.delete(record(row).line)) next.add(record(row).line);
        return next;
      }),
      render: (row) => <Opened record={record(row)} />,
    }} />;
}

export const jsonl: Kind = {
  id: "jsonl", look: "Records", read: "text", shows: endsIn("jsonl", "ndjson"), Body: RecordList,
  meta: (content) => {
    const { records, invalid, columns } = recordsOf(content);
    return [plural(records.length, "record"), invalid && plural(invalid, "invalid line"), plural(columns.length, "field")].filter(Boolean).join(" · ");
  },
};
