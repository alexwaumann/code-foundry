import { memo, useEffect, useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { SearchIcon } from "lucide-react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Kbd } from "@/components/ui/kbd";
import { stepKey } from "@/lib/gotoList";
import { imeKeyDown } from "@/lib/ime";
import { useListSelection } from "@/lib/useListSelection";
import { cn } from "@/lib/utils";

/**
 * The palette's go-to pages' shell (docs/notes/palette-go-to-thread.md): a query field, one
 * flat virtualized list of one-line rows, and a footer with the keys. A page (Go to Thread,
 * components/palette/GotoThread.tsx) owns the query and supplies its rows, how each draws
 * (GotoRow) and what Enter does; the shell owns the highlight, the keys and the scrolling.
 *
 * ↑ ↓ (and ctrl+N / ctrl+P) move the highlight, wrapping; Enter or a click opens the
 * highlighted row; Escape is the dialog's (it closes the palette and hands the keyboard
 * back). A new query highlights the first row. The pointer highlights a row when it moves
 * over it, never by resting where the dialog opened. A page reached from another (Go to Pull
 * Request from the command list) names itself in a chip before the field, and Backspace on
 * the empty field goes back (`back`).
 */

/** Every row is one line of this height (px), which the virtualizer counts on. */
export const GOTO_ROW_HEIGHT = 32;

/**
 * One row's parts: an icon in a fixed slot (so labels line up, an empty slot included), the
 * label (cut with an ellipsis), and muted text on the right. `dimmed` quiets the whole row.
 */
export const GotoRow = memo(function GotoRow({ icon, label, meta, dimmed = false }: { icon: ReactNode; label: ReactNode; meta?: ReactNode; dimmed?: boolean }) {
  return (
    <span className={cn("flex h-full min-w-0 items-center gap-2", dimmed && "opacity-55")} data-dimmed={dimmed || undefined}>
      <span className="flex size-4 shrink-0 items-center justify-center" data-testid="goto-row-icon">
        {icon}
      </span>
      <span className="min-w-0 truncate text-label font-medium text-cf-text" data-testid="goto-row-label">
        {label}
      </span>
      {meta !== undefined && (
        <span className="ml-auto max-w-[45%] shrink-0 truncate pl-3 text-caption text-cf-text-muted" data-testid="goto-row-meta">
          {meta}
        </span>
      )}
    </span>
  );
});

/** Text with one run emphasized (the query's match), in the accent colour. */
export function MatchedText({ text, match }: { text: string; match: readonly [number, number] | null }) {
  if (match === null) return <>{text}</>;
  const [from, to] = match;
  return (
    <>
      {text.slice(0, from)}
      <span className="text-cf-accent" data-hit="">
        {text.slice(from, to)}
      </span>
      {text.slice(to)}
    </>
  );
}

export interface GotoListProps<T> {
  items: readonly T[];
  keyOf: (item: T) => string;
  /** The row's content: a GotoRow. */
  renderItem: (item: T) => ReactNode;
  onOpen: (item: T) => void;
  query: string;
  onQueryChange: (query: string) => void;
  placeholder: string;
  /** The field's and the list's accessible name. */
  label: string;
  /** What the list says when it has no rows. */
  empty: string;
  /** data-testid of the shell; data-mode is the page. */
  page: string;
  /** In place of the search icon: the page's chip, when it was reached from another page. */
  lead?: ReactNode;
  /** Backspace on the empty field runs `run`; the footer names it ("⌫ back to commands"). */
  back?: { label: string; run: () => void };
  /**
   * Draws something for the rows on screen now (not the virtualizer's overscan), for a page
   * that reads what its shown rows lack (Go to Pull Request's untitled rows). Renders nothing visible.
   */
  onScreen?: (shown: readonly T[]) => ReactNode;
}

export function GotoList<T>({ items, keyOf, renderItem, onOpen, query, onQueryChange, placeholder, label, empty, page, lead, back, onScreen }: GotoListProps<T>) {
  const keys = items.map(keyOf);
  const first = keys[0] ?? "";
  // The highlight: the user's row while the query is the same and the row is listed, else the first.
  const [selected, setSelected] = useListSelection<string>(query, (cur, sameQuery) => (sameQuery && keys.includes(cur) ? cur : first), first);
  const listId = useId();
  const optionId = (key: string) => `${listId}-${key}`;
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Opened with a query (typed into the command list before it became this page): the caret
  // goes after it, so the next key adds to it rather than replacing a selection.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (el && el.value !== "") el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  // oxlint-disable-next-line react/incompatible-library -- TanStack Virtual returns unstable functions by design.
  const v = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => GOTO_ROW_HEIGHT,
    getItemKey: (i) => keys[i] ?? i,
    overscan: 12,
    paddingStart: 4,
    paddingEnd: 4,
  });
  const at = keys.indexOf(selected);
  useEffect(() => {
    if (at < 0) return;
    // The first row: the very top, its padding included (wrapping back from the last row lands here).
    if (at === 0) v.scrollToOffset(0);
    else v.scrollToIndex(at, { align: "auto" });
  }, [at, v]);

  const open = (key: string) => {
    const item = items[keys.indexOf(key)];
    if (item !== undefined) onOpen(item);
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // Keys an input method takes (WebKit's confirming Enter has isComposing false, keyCode 229).
    if (imeKeyDown(e.nativeEvent)) return;
    const down = e.key === "ArrowDown" || (e.ctrlKey && e.key === "n");
    if (down || e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) {
      e.preventDefault();
      setSelected(stepKey(keys, selected, down ? 1 : -1));
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      open(selected);
      return;
    }
    if (back && e.key === "Backspace" && query === "") {
      e.preventDefault();
      back.run();
    }
  };
  // The rows on screen: the virtualizer's visible range, without its overscan.
  const range = onScreen ? v.range : null;
  const shown = onScreen ? (range ? items.slice(range.startIndex, range.endIndex + 1) : v.getVirtualItems().flatMap((vi) => items[vi.index] ?? [])) : [];

  return (
    <div className="flex flex-col" data-testid="palette" data-mode={page}>
      <div className="flex h-11 items-center gap-2 border-b px-3">
        {lead ?? <SearchIcon className="size-4 shrink-0 opacity-50" aria-hidden />}
        <input
          ref={inputRef}
          autoFocus
          value={query}
          onChange={(e) => {
            onQueryChange(e.target.value);
          }}
          onKeyDown={onKeyDown}
          placeholder={placeholder}
          aria-label={label}
          role="combobox"
          aria-expanded
          aria-controls={listId}
          aria-activedescendant={at >= 0 ? optionId(selected) : undefined}
          spellCheck={false}
          autoComplete="off"
          className="h-10 min-w-0 flex-1 bg-transparent text-body outline-hidden placeholder:text-cf-placeholder"
          data-testid="goto-input"
        />
      </div>
      <div ref={scrollRef} id={listId} className="h-[min(420px,60vh)] overflow-y-auto px-1" role="listbox" aria-label={label} data-testid="goto-list">
        {items.length === 0 ? (
          <p className="py-6 text-center text-body-sm text-cf-text-muted" data-testid="goto-empty">
            {empty}
          </p>
        ) : (
          <div style={{ height: v.getTotalSize(), position: "relative" }}>
            {v.getVirtualItems().map((vi) => {
              const key = keys[vi.index];
              const item = items[vi.index];
              if (key === undefined || item === undefined) return null;
              const on = key === selected;
              return (
                <div
                  key={key}
                  id={optionId(key)}
                  role="option"
                  aria-selected={on}
                  data-key={key}
                  data-selected={on || undefined}
                  data-testid="goto-row"
                  className={cn("absolute inset-x-0 top-0 cursor-default rounded-sm px-2", on && "bg-cf-control-hover")}
                  style={{ height: vi.size, transform: `translateY(${String(vi.start)}px)` }}
                  onPointerMove={
                    on
                      ? undefined
                      : () => {
                          setSelected(key);
                        }
                  }
                  onMouseDown={(e) => {
                    // Keep the keyboard in the query field.
                    e.preventDefault();
                  }}
                  onClick={() => {
                    onOpen(item);
                  }}
                >
                  {renderItem(item)}
                </div>
              );
            })}
          </div>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-4 border-t px-3 py-1.5 text-caption text-cf-text-muted" data-testid="goto-hints">
        <span className="flex items-center gap-1.5">
          <Kbd size="sm">⏎</Kbd>
          open
        </span>
        {back && (
          <span className="flex items-center gap-1.5">
            <Kbd size="sm">⌫</Kbd>
            {back.label}
          </span>
        )}
        <span className="flex items-center gap-1.5">
          <Kbd size="sm">esc</Kbd>
          close
        </span>
      </div>
      {onScreen?.(shown)}
    </div>
  );
}
