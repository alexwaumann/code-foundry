import { findTab, tabParamsSent } from "@/shell/host";
import type { viewRoles } from "@/api/viewRoles";
import type { LocationChange } from "@/pagelib/view";
import { changeableNow, checkedChange, joinedChanges } from "@/surfaces/pageLocation";

/** What a page sets of its tab's location, unchecked: the answer is the text of why not. */
export type LocationWrite = (change: unknown) => string | undefined;

/**
 * Checks what a page sets, and has `keep` put it in the params of the tab. One write is on its way
 * at a time and those made meanwhile go after it as one, so a page that sets its location with every
 * move of a pointer does not line them up at the daemon.
 */
export function locationWrites(view: keyof typeof viewRoles, target: string | undefined, tabId: string, keep: ((change: LocationChange) => void) | undefined): LocationWrite {
  let next: LocationChange | undefined;
  let sending = false;
  function send(change: LocationChange) {
    sending = true;
    keep?.(change);
    void tabParamsSent("current", tabId).then(() => {
      sending = false;
      const rest = next;
      next = undefined;
      if (rest) send(rest);
    });
  }
  return (asked) => {
    const change = checkedChange(view, target, asked, { ...changeableNow(findTab("current", tabId)?.params ?? {}), ...next });
    if (typeof change === "string") return change;
    if (sending) next = joinedChanges(next ?? {}, change);
    else send(change);
    return undefined;
  };
}
