import { useLayoutEffect, type RefObject } from "react";
import type { FindItems, ViewClient } from "./view";

/** As in Code: `@cf/view` itself would make this and the page's own imports one chunk. */
const { cfView: view } = window as unknown as { cfView: ViewClient };

/**
 * `view.onFind` for the element of a ref, for as long as it is there. Give the items as the
 * component has them now, written in the call: each render replaces the ones before. Null while
 * the app should search what the element draws.
 */
export function useFind(ref: RefObject<Element | null>, items: FindItems | null): void {
  // After each render, which is when the items or the element can be others.
  useLayoutEffect(() => ref.current && items ? view.onFind(ref.current, items) : undefined);
}
