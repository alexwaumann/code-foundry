import type { KeyboardEvent, ReactNode } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown } from "@cf/icons";
import { VirtualList } from "@cf/view";
import type { Column, Sort } from "../table.js";

/** Rows that open under themselves, as a record into its tree. */
export interface Opening {
  isOpen: (row: number) => boolean;
  toggle: (row: number) => void;
  render: (row: number) => ReactNode;
}

interface GridProps {
  label: string;
  columns: readonly Column[];
  /** The rows in the order shown, as the caller's indexes. */
  order: readonly number[];
  /** The number in a row's first column: its place in the file. */
  number: (row: number) => number;
  cell: (row: number, column: number) => ReactNode;
  /** What a row says, for ⌘F. */
  text: (row: number) => string;
  /** A row drawn across all columns, such as a line that is no object. Null for one with cells. */
  across?: (row: number) => ReactNode;
  /** A row that is wrong, such as a line that is no JSON. */
  flagged?: (row: number) => boolean;
  sort: Sort | null;
  onSort: (column: number) => void;
  opening?: Opening;
}

/** A table that scrolls with the page: a header that stays, whose names sort the rows, and a
 * column of numbers that stays at the left. */
export function Grid({ label, columns, order, number, cell, text, across, flagged, sort, onSort, opening }: GridProps) {
  // Wide enough for the values, and for the name with its sort arrow beside it.
  const template = ["6ch", ...columns.map((column, i) => `calc(${Math.max(column.width, (column.name || `column ${i + 1}`).length + 2) + 1}ch + 24px)`)].join(" ");
  const keys = order.map(String);
  const row = (row: number) => {
    const whole = across?.(row);
    const line = <div className="grid-row" style={{ gridTemplateColumns: template }} data-flagged={flagged?.(row) || undefined}>
      <span className="number">{number(row)}</span>
      {whole != null ? <span className="across">{whole}</span>
        : columns.map((column, i) => <span key={i} className={column.numeric ? "numeric" : undefined}>{cell(row, i)}</span>)}
    </div>;
    if (!opening) return line;
    const open = opening.isOpen(row);
    const toggle = (e: KeyboardEvent) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      opening.toggle(row);
    };
    return <div className="grid-record">
      <div role="button" tabIndex={0} aria-expanded={open} onClick={() => opening.toggle(row)} onKeyDown={toggle}>{line}</div>
      {open && <div className="grid-opened">{opening.render(row)}</div>}
    </div>;
  };
  return <div className="grid-table" role="table" aria-label={label}>
    <div className="grid-head" role="row">
      <div className="grid-row" style={{ gridTemplateColumns: template }}>
        <span className="number" />
        {columns.map((column, i) => {
          const sorted = sort?.column === i ? sort.descending ? "descending" : "ascending" : "none";
          const Icon = sorted === "ascending" ? ArrowUp : sorted === "descending" ? ArrowDown : ArrowUpDown;
          return <span key={i} role="columnheader" aria-sort={sorted}>
            <button type="button" className={column.numeric ? "numeric" : undefined} onClick={() => onSort(i)}>
              <span className={column.name ? undefined : "unnamed"}>{column.name || `column ${i + 1}`}</span><Icon data-sorted={sorted !== "none" || undefined} />
            </button>
          </span>;
        })}
      </div>
    </div>
    <VirtualList label="Rows" items={keys} estimateSize={29} getText={(key) => text(Number(key))} renderItem={(key) => row(Number(key))} />
  </div>;
}
