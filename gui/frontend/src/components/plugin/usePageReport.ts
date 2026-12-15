import { useEffect, useRef } from "react";
import { reportPageErrors, type PageErrorReport } from "@/api/plugin";
import type { PageError } from "@/lib/pageErrors";

/**
 * Tells the daemon what went wrong in the document on screen, which is where the plugin's log
 * and `plugin surface` have it from. `failure` is why it ended, null while it is up. A document
 * without errors is only worth a word when the one before it had some.
 */
export function usePageReport(page: { instance: string; preferencesId: string | undefined; version: number }, failure: string | null, errors: readonly PageError[]) {
  const { instance, preferencesId } = page;
  const version = useRef(page.version);
  useEffect(() => { version.current = page.version; });
  const told = useRef("");
  const last = useRef(Promise.resolve());
  useEffect(() => {
    if (!preferencesId) return;
    const list: PageErrorReport[] = errors.map(e => ({ message: `${e.call}: ${e.message}`, failed: false, count: e.count }));
    if (failure !== null) list.push({ message: failure, failed: true, count: 1 });
    if (list.length === 0 && told.current !== instance) return;
    told.current = list.length > 0 ? instance : "";
    // In order, or an old list could replace a newer one. A page that has gone since has no use for it.
    last.current = last.current.then(() => reportPageErrors({ instance, preferencesId, version: version.current }, list)).catch(() => {});
  }, [instance, preferencesId, failure, errors]);
}
