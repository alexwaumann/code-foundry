import { useCallback, useRef } from "react";
import { usePreference, useView, view, type DiffLocation, type LocationChange } from "@cf/view";
import { fresh, moved } from "./sides.js";

/** What the tab shows, and how to change it. The app's Diff tab keeps it, and one that this page shows on its own keeps it here. */
export function useLocation(given: Partial<DiffLocation> | null | undefined) {
  const [own, setOwn] = usePreference("location", fresh);
  const instance = useView()?.instance;
  const inApp = !!given;
  // The location the app had told when the page last asked it for a change.
  const asked = useRef<Partial<DiffLocation> | null | undefined>(undefined);
  const go = useCallback((change: LocationChange) => {
    asked.current = given;
    if (inApp) view.setLocation?.(change, instance);
    else setOwn((now) => moved(now, change));
  }, [given, inApp, instance, setOwn]);
  // The first file shown goes in a tab with no file, and not while a change is on its way to the app: a file picked
  // then is the tab's already, and the list answering again before the app has it must not undo it.
  const first = useCallback((change: LocationChange) => {
    if (!inApp || asked.current !== given) go(change);
  }, [given, inApp, go]);
  return { location: given ? { ...fresh, ...given } : own, go, first };
}
