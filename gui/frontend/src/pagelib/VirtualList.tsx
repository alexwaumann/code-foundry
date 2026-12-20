import { defaultRangeExtractor, useWindowVirtualizer } from "@tanstack/react-virtual";
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { useFind } from "./useFind";

export interface VirtualListProps {
  label: string;
  /** Unique keys in display order. Keep row state outside the list. */
  items: readonly string[];
  renderItem: (key: string, index: number) => ReactNode;
  /** The text that a row shows, drawn or not. With it ⌘F finds in all rows, without it in those near the view of a list of more than 40. */
  getText?: (key: string, index: number) => string;
  /** Approximate row height in CSS pixels until measured. Defaults to 48. */
  estimateSize?: number;
  /** Keep a keyboard navigation target mounted until it receives focus. */
  activeItem?: string;
  className?: string;
}

const reset = { margin: 0, padding: 0, listStyle: "none" };

/** A vertical list that scrolls with the document. Rows can wrap and change height. */
export function VirtualList(props: VirtualListProps) {
  return props.items.length > 40 ? <WindowList {...props} /> : <WholeList {...props} />;
}

/** What ⌘F finds in is the rows' texts at any length, so that it counts the same. */
function useRowFind(list: RefObject<HTMLUListElement | null>, { items, getText }: VirtualListProps, reveal: (index: number) => void) {
  useFind(list, getText ? {
    texts: () => items.map(getText),
    element: (index) => list.current?.querySelector(`:scope > [data-index="${String(index)}"]`),
    reveal,
  } : null);
}

function WholeList(props: VirtualListProps) {
  const { items, label, className, renderItem } = props;
  const list = useRef<HTMLUListElement>(null);
  useRowFind(list, props, () => undefined);
  return (
    <ul ref={list} aria-label={label} className={className} style={reset}>
      {items.map((id, index) => <li key={id} data-index={index}>{renderItem(id, index)}</li>)}
    </ul>
  );
}

function WindowList(props: VirtualListProps) {
  const { label, items, renderItem, activeItem, estimateSize = 48, className } = props;
  const list = useRef<HTMLUListElement>(null);
  const [margin, setMargin] = useState(0);
  // Headers, filters and earlier lists can resize independently of the viewport.
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const measure = () => { setMargin(Math.round(el.getBoundingClientRect().top + window.scrollY)); };
    measure();
    // Defer React state changes out of the resize notification.
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(document.body);
    window.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  // Keep a focused control alive even when the user scrolls it out of view.
  const [focus, setFocus] = useState<string | null>(null);
  const focused = useMemo(() => focus === null ? -1 : items.indexOf(focus), [items, focus]);
  const active = useMemo(() => activeItem === undefined ? -1 : items.indexOf(activeItem), [items, activeItem]);
  const getItemKey = useCallback((index: number) => items[index] ?? index, [items]);
  // oxlint-disable-next-line react/incompatible-library -- TanStack Virtual returns unstable functions by design.
  const v = useWindowVirtualizer<HTMLLIElement>({
    count: items.length,
    getItemKey,
    estimateSize: () => Number.isFinite(estimateSize) && estimateSize > 0 ? estimateSize : 48,
    scrollMargin: margin,
    overscan: 5,
    useFlushSync: false,
    rangeExtractor: (range) => {
      const indices = defaultRangeExtractor(range);
      for (const extra of [focused, active]) {
        if (extra >= 0 && !indices.includes(extra)) indices.push(extra);
      }
      return indices.sort((a, b) => a - b);
    },
  });
  useRowFind(list, props, (index) => { v.scrollToIndex(index, { align: "center" }); });
  return (
    <ul ref={list} aria-label={label} className={className} style={{ ...reset, position: "relative", height: v.getTotalSize() }}>
      {v.getVirtualItems().map(({ index, key, start }) => {
        const id = items[index];
        if (id === undefined) return null;
        return (
          <li key={key} data-index={index} ref={v.measureElement} aria-posinset={index + 1} aria-setsize={items.length}
            onFocusCapture={() => { setFocus(id); }} onBlurCapture={() => { setFocus(null); }}
            style={{ position: "absolute", left: 0, right: 0, top: start - margin }}>
            {renderItem(id, index)}
          </li>
        );
      })}
    </ul>
  );
}
