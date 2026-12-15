import { useMemo, type ReactNode } from "react";
import { RowList } from "@/components/prs/RowList";
import { useNav, type NavItem } from "@/lib/nav";
import { NavProvider, NavRow } from "@/lib/NavRow";
import { cn } from "@/lib/utils";

export interface ListBoxProps {
  /** What a screen reader calls the list. */
  label: string;
  /** Unique keys in display order. */
  items: readonly string[];
  renderItem: (key: string) => ReactNode;
  /** A click on a row, or Enter or Space at the cursor. */
  onPick: (key: string) => void;
  /** The picked row: the cursor goes there, and the list scrolls to it, each time this is another one. */
  current?: string | null | undefined;
  /** The same for every row, in pixels. */
  rowHeight?: number;
  /** Pixels, or "100%" in a parent with a height. Past it the list scrolls in itself. */
  maxHeight?: number | string;
  /** What hovering a row shows: what the row hides, or with `whenTruncated` its own text while that is cut short. */
  tip?: (key: string) => { label: string; whenTruncated?: boolean } | undefined;
  /** Of each row. */
  className?: string;
}

/**
 * A list to pick one row from, of any length, as the app's file and commit lists are: it scrolls in
 * its own box, draws only what shows, and stays on the same row when others come and go. With the
 * focus in it the arrows, j and k, Home and End move a cursor.
 */
export function ListBox({ label, items, renderItem, onPick, current = null, rowHeight = 30, maxHeight = "100%", tip, className }: ListBoxProps) {
  const rows = useMemo<NavItem[]>(() => items.map((key) => ({ key, activate: () => { onPick(key); } })), [items, onPick]);
  const nav = useNav(rows, { follow: current });
  // A column, so that the box in it is never taller than this one: a share of a height that is itself a limit is no limit.
  return (
    <NavProvider value={nav.ctx}>
      <div data-slot="list-box" tabIndex={0} role="listbox" aria-label={label} aria-activedescendant={nav.activeDescendant} className="flex min-h-0 flex-col outline-none" style={{ maxHeight }} onKeyDown={nav.onKeyDown}>
        <RowList rows={items} rowKey={String} rowHeight={rowHeight} maxHeight={maxHeight} capped keepPlace render={(key) => {
          const hint = tip?.(key);
          return <NavRow navKey={key} activateOnClick className={cn("flex h-full min-w-0 items-center gap-2 px-1.5 text-body-sm", className)} {...(hint && { tip: hint.label, tipWhenTruncated: hint.whenTruncated })}>{renderItem(key)}</NavRow>;
        }} />
      </div>
    </NavProvider>
  );
}
