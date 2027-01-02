import { Fragment, useEffect, useState, type ReactNode } from "react";
import { usePluginSurfacesStore, type SurfaceEntry } from "@/stores/pluginSurfaces";
import { HeldContext } from "./heldContext";

/**
 * How long the page before waits for the next one's watch, live: a busy machine may take a second.
 * Past it, the next body shows as any new one does, with its opening bars, and the document stands
 * in for it meanwhile (standIn.ts): a press that changes nothing for longer looks lost, and the
 * bars say that it was not.
 */
export const CARRY_MS = 2000;

/** The watch has said what its page is, or that there is none to show. */
function settled(e: SurfaceEntry | undefined): boolean {
  if (!e) return false;
  if (e.phase === "live") return e.page !== null || e.version > 0;
  return e.error !== null || (e.phase !== "connecting" && e.phase !== "opening");
}

interface Shown {
  watchKey: string;
  carries: string;
  element: ReactNode;
}

/**
 * A tab's move to a view of the same family drawn by the same plugin, the Projects tab's overview
 * and pages (hostkit.ViewRole.Family): the body before stays, with its page on screen and live,
 * until the next one's watch has its page. Both then change in one commit, and the next page takes
 * the document as the last one lets go of it: never blocked in between, so it keeps the keyboard,
 * and drawn over, not covered (NativePage's `stayed`). As a move within one target, where only the
 * location changes.
 *
 * `carries` names the family and the plugin, "" for a body that carries nothing; `watchKey` is its
 * watch's. `children` is the body, whose page waits while HeldContext says so.
 */
export function FamilyCarry({ watchKey, carries, children }: { watchKey: string; carries: string; children: ReactNode }) {
  // The body shown last, as it was then: the one before, once another comes.
  const [before, setBefore] = useState<Shown | null>(null);
  const ready = usePluginSurfacesStore((s) => settled(s.watches[watchKey]));
  const [late, setLate] = useState("");
  const carrying = !!carries && !!before && before.watchKey !== watchKey && before.carries === carries && !ready && late !== watchKey;
  if (!carrying && (before === null || before.element !== children || before.watchKey !== watchKey || before.carries !== carries)) setBefore({ watchKey, carries, element: children });
  useEffect(() => {
    if (!carrying) return;
    const timer = setTimeout(() => { setLate(watchKey); }, CARRY_MS);
    return () => { clearTimeout(timer); };
  }, [carrying, watchKey]);
  // Each body keyed by its watch, in one list, so that the next one goes on where it was once the
  // last one goes, and the last one stays where it was while both show.
  return [
    carrying ? <Fragment key={before.watchKey}><HeldContext.Provider value={false}>{before.element}</HeldContext.Provider></Fragment> : null,
    <Fragment key={watchKey}><HeldContext.Provider value={carrying}>{children}</HeldContext.Provider></Fragment>,
  ];
}
