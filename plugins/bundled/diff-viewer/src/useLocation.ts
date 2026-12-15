import { useCallback } from "react";
import { usePreference, useView, view, type DiffLocation, type LocationChange } from "@cf/view";
import { fresh, moved } from "./sides.js";

/** What the tab shows, and how to change it. The app's Diff tab keeps it, and one that this page shows on its own keeps it here. */
export function useLocation(given: Partial<DiffLocation> | null | undefined) {
  const [own, setOwn] = usePreference("location", fresh);
  const instance = useView()?.instance;
  const inApp = !!given;
  const go = useCallback((change: LocationChange) => {
    if (inApp) view.setLocation?.(change, instance);
    else setOwn((now) => moved(now, change));
  }, [inApp, instance, setOwn]);
  return { location: given ? { ...fresh, ...given } : own, go };
}
