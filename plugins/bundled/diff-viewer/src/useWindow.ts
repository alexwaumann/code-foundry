import { useSyncExternalStore } from "react";

const subscribe = (tell: () => void) => {
  addEventListener("resize", tell);
  return () => removeEventListener("resize", tell);
};

/** The page is as large as the tab, so its window is what there is to lay out in. */
export const useWidthOver = (width: number) => useSyncExternalStore(subscribe, () => innerWidth >= width);
export const useHeight = () => useSyncExternalStore(subscribe, () => innerHeight);
