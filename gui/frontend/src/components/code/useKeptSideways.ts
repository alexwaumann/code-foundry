import { useCallback, useRef } from "react";

/**
 * Keeps how far a code view is scrolled sideways when the library draws its rows anew, as it
 * does when a large text's colours arrive: WebKit may lay the box out once with the old rows
 * gone and the new ones not there yet, and then it is at its start again. Give the result to
 * the library after it drew.
 */
export function useKeptSideways(): (container: HTMLElement) => void {
  const listening = useRef<ShadowRoot | null>(null);
  // By column. The scroll that a drawing caused is told after it, so this is the reader's.
  const at = useRef(new WeakMap<Element, number>());
  return useCallback((container) => {
    const root = container.shadowRoot;
    if (!root) return;
    if (listening.current !== root) {
      listening.current = root;
      root.addEventListener("scroll", ({ target }) => target instanceof Element && at.current.set(target, target.scrollLeft), { capture: true, passive: true });
    }
    for (const column of root.querySelectorAll("[data-code]")) {
      const was = at.current.get(column) ?? 0;
      if (was > 0 && column.scrollLeft === 0) column.scrollLeft = was;
    }
  }, []);
}
