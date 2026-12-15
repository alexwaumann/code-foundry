import { useMemo } from "react";
import type { FilePreview } from "@/api/files";
import type { PageAccessView } from "@/api/page";
import { NOT_TRUSTED, pageUnavailable } from "@/lib/bridge";
import { usePanelKey } from "@/shell/panelKeyContext";
import { inlinePage } from "@/lib/inlinePage";
import type { PageBridge } from "@/stores/bridgeHost";
import { useThreadStore } from "@/stores/thread";

const THREAD_KEY = "thread:";

/**
 * Whom a File tab's HTML page acts for, and what it may do (docs/notes/page-ownership-gui.md).
 *
 * The daemon decides (the grant's `page`, FilePreview.page). An untrusted page gets nothing,
 * whichever thread owns it. A trusted one gets the whole bridge, and acts for the tab's own
 * thread when that is one of its owners (each that showed or wrote it, and the thread whose
 * pages directory holds it), otherwise for the page's first owner (`ownerThread`), which
 * stays the same whoever shows the page later, whether or not the thread's view was ever
 * open; `actsFor` names that thread when it is not the tab's own. So a tab opened from a
 * thread's card acts for the card's thread, as the card does. A trusted page no thread owns
 * has the bridge without a thread. Its cf.storage is its file's either way.
 *
 * The title is the tab's own (`own`), else the latest the owning thread's log showed the file
 * with (the log may be absent: "" then).
 */
export function usePageThread(abs: string, own?: { title: string }, preview?: FilePreview | null): PageOf {
  const key = usePanelKey();
  const tabThread = key.startsWith(THREAD_KEY) ? key.slice(THREAD_KEY.length) : "";
  const access = preview?.page ?? null;
  const thread = access?.trusted ? actingOwner(access, tabThread) : "";
  const logThread = thread || tabThread;
  // The log's items change as the thread streams; the scan runs only when they do.
  const byId = useThreadStore((s) => (logThread ? s.logs[logThread]?.byId : undefined));
  const shown = useMemo(() => {
    if (!byId || !abs) return null;
    let found: { title: string } | null = null;
    for (const it of Object.values(byId)) {
      if (it.kind !== "html") continue;
      const page = inlinePage(it);
      // The latest showing's title (a page shown again after an edit may have a new one).
      if (page.abs === abs && (found === null || page.title)) found = { title: page.title };
    }
    return found;
  }, [byId, abs]);
  // The tab's own title wins: it is what the user sees on the tab.
  const title = own?.title || shown?.title || "";
  return useMemo(
    () => ({ thread: thread || null, title, actsFor: thread === tabThread ? "" : thread, access, bridge: pageBridge(access, tabThread) }),
    [access, tabThread, thread, title],
  );
}

/**
 * The owner a page acts for in a view of `viewThread` ("" for none): that thread when it owns
 * the page, else the page's first owner. "" for a page no thread owns.
 */
export function actingOwner(access: PageAccessView, viewThread: string): string {
  if (viewThread !== "" && access.owners.some((o) => o.thread === viewThread)) return viewThread;
  return access.ownerThread;
}

/** What a page may do in a view of `viewThread` ("" for none): all of the bridge when it is trusted, else nothing. */
export function pageBridge(access: PageAccessView | null | undefined, viewThread: string): PageBridge {
  if (access?.trusted) return { kind: "trusted", path: access.path, thread: actingOwner(access, viewThread) };
  return { kind: "refused", error: access?.unavailableReason ? pageUnavailable(access.unavailableReason) : NOT_TRUSTED };
}

/** Whom a File tab's page acts for and what it may do. */
export interface PageOf {
  /** The thread the page acts for (its bridge); null for none. */
  thread: string | null;
  /** The title it was shown with; "" for none. */
  title: string;
  /** The thread the page acts for when that is not the tab's own thread (or the tab has none), to name it; "" otherwise. */
  actsFor: string;
  /** The daemon's word; null until the grant is here. */
  access: PageAccessView | null;
  /** What the page may do (HtmlFrame's `bridge`). */
  bridge: PageBridge;
}
