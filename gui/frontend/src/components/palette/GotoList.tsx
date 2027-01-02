import { memo, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { SearchIcon } from "lucide-react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Kbd } from "@/components/ui/kbd";
import { Tip } from "@/components/ui/tooltip";
import { gotoLines, isTitle, stepKey, type GotoLine } from "@/lib/gotoList";
import { imeKeyDown } from "@/lib/ime";
import { useListSelection } from "@/lib/useListSelection";
import { cn } from "@/lib/utils";

/**
 * The palette's go-to pages' shell: a query field, one flat virtualized list of one-line
 * rows, and a footer with the keys (or, in a dialog of its own, the page's footer). A page (Go to Thread,
 * components/palette/GotoThread.tsx) owns the query and supplies its rows, how each draws
 * (GotoRow) and what Enter does; the shell owns the highlight, the keys and the scrolling.
 *
 * ↑ ↓ (and ctrl+N / ctrl+P) move the highlight, wrapping; Enter or a click opens the
 * highlighted row; Escape is the dialog's (it closes the palette and hands the keyboard
 * back). A new query highlights the first row. The pointer highlights a row when it moves
 * over it, never by resting where the dialog opened. A page reached from another (Go to Pull
 * Request from the command list) names itself in a chip before the field, and Backspace on
 * the empty field goes back (`back`).
 *
 * A page may put its rows in groups (`groupOf`): each group that has rows starts with its title,
 * which the keys and the pointer pass over. A row may be dimmed with the reason why (GotoRow), and
 * stays one to open, so that what it opens can say more, unless the page says it cannot be picked
 * (`pickable`). The highlight starts on the first row that can be, and on none when no row can.
 * When rows stop being pickable after the list opened (a daemon's answer dims the highlighted
 * one), the highlight moves on to the first that can only while the user has not moved it or typed.
 */

/** Every row is one line of this height (px), which the virtualizer counts on. */
export const GOTO_ROW_HEIGHT = 32;
/** A group's title above its rows (px). */
export const GOTO_GROUP_HEIGHT = 28;

/**
 * One row's parts: an icon in a fixed slot (so labels line up, an empty slot included), the
 * label (cut with an ellipsis), and muted text on the right. `dimmed` quiets the whole row; a
 * reason given there is said whole on the right after the meta, which is cut first.
 */
export const GotoRow = memo(function GotoRow({ icon, label, meta, dimmed = false }: { icon: ReactNode; label: ReactNode; meta?: ReactNode; dimmed?: boolean | string }) {
  const reason = typeof dimmed === "string" && dimmed !== "" ? dimmed : null;
  return (
    <span className={cn("flex h-full min-w-0 items-center gap-2", dimmed !== false && "opacity-55")} data-dimmed={dimmed !== false || undefined}>
      <span className="flex size-4 shrink-0 items-center justify-center" data-testid="goto-row-icon">
        {icon}
      </span>
      <span className="min-w-0 truncate text-label font-medium text-cf-text" data-testid="goto-row-label">
        {label}
      </span>
      {(meta !== undefined || reason !== null) && (
        <span className={cn("ml-auto flex min-w-0 shrink-0 pl-3 text-caption whitespace-nowrap text-cf-text-muted", reason === null ? "max-w-[45%]" : "max-w-[55%]")} data-testid="goto-row-meta">
          {meta !== undefined && <span className="min-w-0 truncate">{meta}</span>}
          {/* Why the row is quiet is said whole: the meta before it gives way. */}
          {reason !== null && (
            <span className="shrink-0" data-testid="goto-row-reason">
              {meta !== undefined && "\u00a0·\u00a0"}
              {reason}
            </span>
          )}
        </span>
      )}
    </span>
  );
});

/**
 * The chip before a picking page's field: what is picked and for whom ("Pick a thread for Page
 * "a.html""), the user's own pick without the "for", or what the pick is for (`purpose`: "Merge a
 * pull request"). It stays while the user types, and a long name is cut short, whole in its tooltip.
 */
export function PickLead({ kind, caller, purpose = "" }: { kind: string; caller: string; purpose?: string | undefined }) {
  const text = purpose || (caller ? `Pick a ${kind} for ${caller}` : `Pick a ${kind}`);
  return (
    <Tip label={text} whenTruncated>
      <span className="max-w-[55%] shrink-0 truncate rounded-sm bg-cf-control-hover px-1.5 py-0.5 text-body-sm whitespace-nowrap text-cf-text" data-testid="goto-pick">
        {text}
      </span>
    </Tip>
  );
}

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
  /** In place of the search icon: the page's chip, when it was reached from another page or picks for a caller. */
  lead?: ReactNode;
  /** The group of a row, in the order the rows come: each group starts with this title. "" for none. */
  groupOf?: (item: T) => string;
  /** What the footer says that Enter does: "open" unless the page picks for a caller. */
  enter?: string;
  /** Backspace on the empty field runs `run`; the footer names it ("⌫ back to commands"). */
  back?: { label: string; run: () => void };
  /**
   * Draws something for the rows on screen now (not the virtualizer's overscan), for a page
   * that reads what its shown rows lack (Go to Pull Request's untitled rows). Renders nothing visible.
   */
  onScreen?: (shown: readonly T[]) => ReactNode;
  /**
   * In place of the key hints: the row a picker in a dialog of its own ends with (its Cancel).
   * Such a dialog says no keys as text, and Enter taking the highlighted row needs no saying.
   */
  footer?: ReactNode;
  /** The list is as tall as its rows, up to its usual height, rather than always that tall: a dialog of its own with a few rows. */
  fit?: boolean;
  /** Whether a row can be picked (a plugin's greyed row cannot); the highlight starts on the first that can. Default: every row. */
  pickable?: (item: T) => boolean;
}

export function GotoList<T>({ items, keyOf, renderItem, onOpen, query, onQueryChange, placeholder, label, empty, page, lead, groupOf, enter = "open", back, onScreen, footer, fit = false, pickable }: GotoListProps<T>) {
  const keys = items.map(keyOf);
  const lines = gotoLines(items, groupOf);
  const lineOf = new Map(lines.flatMap((l, at) => ("index" in l ? [[l.index, at] as const] : [])));
  const canPick = new Set(pickable ? keys.filter((_, i) => pickable(items[i] as T)) : keys);
  // The first row that can be picked; "" (no highlight) when none can.
  const first = keys.find((k) => canPick.has(k)) ?? "";
  // Whether the user has moved the highlight or typed since the list opened: from then on a row
  // that stops being pickable keeps the highlight, which the user put there or kept.
  const [touched, setTouched] = useState(false);
  // The highlight: the user's row while the query is the same and the row is listed, else the
  // first that can be picked; before the user has touched it, the first too when its row stops being pickable.
  const [selected, setSelected] = useListSelection<string>(query, (cur, sameQuery) => (sameQuery && keys.includes(cur) && (touched || canPick.has(cur)) ? cur : first), first);
  const move = (key: string) => {
    setTouched(true);
    setSelected(key);
  };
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
    count: lines.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => (isTitle(lines[i]) ? GOTO_GROUP_HEIGHT : GOTO_ROW_HEIGHT),
    getItemKey: (i) => {
      const l = lines[i];
      if (l === undefined) return i;
      return "title" in l ? `group:${l.title}:${String(i)}` : (keys[l.index] ?? i);
    },
    overscan: 12,
    paddingStart: 4,
    paddingEnd: 4,
  });
  const at = keys.indexOf(selected);
  const line = at < 0 ? -1 : (lineOf.get(at) ?? -1);
  useEffect(() => {
    if (line < 0) return;
    // The first row: the very top, its padding and its group's title included (wrapping back
    // from the last row lands here); a row under its group's title brings the title with it.
    if (at === 0) v.scrollToOffset(0);
    else v.scrollToIndex(line > 0 && isTitle(lines[line - 1]) ? line - 1 : line, { align: "auto" });
    // oxlint-disable-next-line react/exhaustive-deps -- lines follow items, which `at` and `line` already say.
  }, [at, line, v]);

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
      move(stepKey(keys, selected, down ? 1 : -1));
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
  const itemsOf = (from: readonly GotoLine[]) => from.flatMap((l) => ("index" in l ? (items[l.index] ?? []) : []));
  const shown = onScreen ? (range ? itemsOf(lines.slice(range.startIndex, range.endIndex + 1)) : itemsOf(v.getVirtualItems().flatMap((vi) => lines[vi.index] ?? []))) : [];

  return (
    <div className="flex flex-col" data-testid="palette" data-mode={page}>
      <div className="flex h-11 items-center gap-2 border-b px-3">
        {lead ?? <SearchIcon className="size-4 shrink-0 opacity-50" aria-hidden />}
        <input
          ref={inputRef}
          autoFocus
          value={query}
          onChange={(e) => {
            setTouched(true);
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
      <div ref={scrollRef} id={listId} className={cn(fit ? "max-h-[min(420px,60vh)]" : "h-[min(420px,60vh)]", "overflow-y-auto px-1")} role="listbox" aria-label={label} data-testid="goto-list">
        {items.length === 0 ? (
          <p className="py-6 text-center text-body-sm text-cf-text-muted" data-testid="goto-empty">
            {empty}
          </p>
        ) : (
          <div style={{ height: v.getTotalSize(), position: "relative" }}>
            {v.getVirtualItems().map((vi) => {
              const l = lines[vi.index];
              if (l === undefined) return null;
              if ("title" in l) {
                return (
                  <div
                    key={vi.key}
                    role="presentation"
                    data-testid="goto-group"
                    className="absolute inset-x-0 top-0 flex items-end px-2 pb-1 text-caption font-medium text-cf-text-muted"
                    style={{ height: vi.size, transform: `translateY(${String(vi.start)}px)` }}
                    onMouseDown={(e) => {
                      e.preventDefault();
                    }}
                  >
                    {l.title}
                  </div>
                );
              }
              const key = keys[l.index];
              const item = items[l.index];
              if (key === undefined || item === undefined) return null;
              const on = key === selected;
              return (
                <div
                  key={key}
                  id={optionId(key)}
                  role="option"
                  aria-selected={on}
                  aria-setsize={items.length}
                  aria-posinset={l.index + 1}
                  data-key={key}
                  data-selected={on || undefined}
                  data-testid="goto-row"
                  className={cn("absolute inset-x-0 top-0 cursor-default rounded-sm px-2", on && "bg-cf-control-hover")}
                  style={{ height: vi.size, transform: `translateY(${String(vi.start)}px)` }}
                  onPointerMove={
                    on
                      ? undefined
                      : () => {
                          move(key);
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
      {footer ?? (
        <div className="flex shrink-0 items-center gap-4 border-t px-3 py-1.5 text-caption text-cf-text-muted" data-testid="goto-hints">
          <span className="flex items-center gap-1.5">
            <Kbd size="sm">⏎</Kbd>
            {enter}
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
      )}
      {onScreen?.(shown)}
    </div>
  );
}
