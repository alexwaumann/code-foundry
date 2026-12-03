import { useCallback, useEffect, useState, type RefObject } from "react";

/**
 * Whether a scroller has more above and below what shows, kept up to date as it scrolls, as it
 * resizes and as its content grows (`contentHeight`, or `content`: an element inside it whose
 * size is watched, for a scroller whose rows are not counted in a figure). The rail's groups
 * and its section cards fade the edge that has more (railLook edgeMask;
 * docs/notes/sidebar-rail.md), as do the thread info card's capped lists (threadinfo/CappedList).
 */
export function useEdges(
  ref: RefObject<HTMLDivElement | null>,
  contentHeight: number,
  content?: RefObject<HTMLDivElement | null>,
): { top: boolean; bottom: boolean; onScroll: () => void } {
  const [edges, setEdges] = useState({ top: false, bottom: false });
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const top = el.scrollTop > 0;
    const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
    setEdges((e) => (e.top === top && e.bottom === bottom ? e : { top, bottom }));
  }, [ref]);
  useEffect(() => {
    measure();
  }, [measure, contentHeight]);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (content?.current) ro.observe(content.current);
    return () => {
      ro.disconnect();
    };
  }, [ref, content, measure]);
  return { ...edges, onScroll: measure };
}
