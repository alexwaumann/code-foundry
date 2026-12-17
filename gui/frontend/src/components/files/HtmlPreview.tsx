import { useState } from "react";
import { Shield, ShieldCheck, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { tildify } from "@/lib/path";
import type { PageError } from "@/lib/pageErrors";
import { cn } from "@/lib/utils";
import { useShellPane } from "@/shell/paneContext";
import { usePanelKey } from "@/shell/panelKeyContext";
import { useThreadsStore } from "@/stores/threads";
import { DedicatedHtml } from "./DedicatedHtml";
import { usePreviewNavigation } from "./usePreviewNavigation";
import { PageErrors } from "./PageErrors";
import { PageTrust } from "./PageTrust";
import { PageUpdate } from "./PageUpdate";
import { pageFooterLead } from "./pageFooter";
import { pageScrollKey } from "./pageScroll";
import { usePreviewGrant } from "./previewGrant";
import { usePageThread } from "./usePageThread";
import { FileEmptyState, FileLoading } from "./states";

/**
 * An HTML file rendered live: the daemon serves it, and everything under its scope (its
 * checkout, else its directory; the file alone when that directory is home or another
 * folder too broad to hand a page), at a granted URL (FilesystemService.PreviewFile), so its
 * scripts run and its relative links, stylesheets, scripts and images resolve; the network
 * is open for CDNs. A srcdoc frame could do none of that: its links resolved against the
 * app's own URL and navigated the frame into the app's blank shell (docs/notes/
 * html-preview-interactive.md). The frame (HtmlFrame, shared with a thread's inline pages)
 * reloads when the file's text changes (the thread edited it), and the page in it when a file
 * it loaded under its scope is written (its stylesheet, its script). A footer says what the
 * page can reach.
 *
 * Whom the page acts for comes with the grant (usePageThread; docs/notes/page-ownership-gui.md,
 * page-storage-per-file.md): a trusted page for the tab's own thread when it owns the page, else
 * the page's first owner, named in the footer when that is not the tab's thread. The footer says
 * which, in every state (pageFooterLead), and trusts the page or stops (PageTrust). The tab
 * follows the daemon's word about the page whenever it changes (docs/notes/page-access-live.md):
 * a trust decision made anywhere or a new or removed owner (the page event,
 * stores/pageAnswers.ts), a Refresh, an edit, and a call the daemon refused because the page is
 * not trusted any more (`onStale`) read the grant
 * again; the frame follows the new grant (HtmlFrame). Where the reader left the page is kept
 * per tab (the panel and the file) while the app runs, and the page opens there when the tab
 * loads it again (HtmlFrame `scrollKey`, docs/notes/pages-tab-polish.md).
 */
export function HtmlPreview({ path, text, name, page: own, reloads = 0 }: { path: string; text: string; name: string; page?: { title: string } | undefined; /** The user's Refresh presses: each loads the page again, as written. */ reloads?: number }) {
  const grant = usePreviewGrant("", path);
  const panelKey = usePanelKey();
  const pane = useShellPane();
  const page = usePageThread(path, own, grant.preview);
  const access = page.access;
  // A new key remounts the frame when the text changes (derived state, not an effect, so the first render loads once).
  const [prevText, setPrevText] = useState(text);
  const [version, setVersion] = useState(0);
  const [errors, setErrors] = useState<readonly PageError[]>([]);
  const [outdated, setOutdated] = useState(false);
  const ownerName = useThreadsStore((s) => (page.actsFor ? s.byId[page.actsFor]?.name || page.actsFor : ""));
  // The user's Refresh presses, last seen: each reads the grant again too.
  const [prevReloads, setPrevReloads] = useState(reloads);
  // An edit or a Refresh loads the page again: under what the daemon says of it now (its owner
  // may be gone, its trust changed), not what it said when the tab opened.
  if (text !== prevText) {
    setPrevText(text);
    setVersion(version + 1);
    grant.retry();
  }
  if (reloads !== prevReloads) {
    setPrevReloads(reloads);
    grant.retry();
  }

  const navigation = usePreviewNavigation(access?.documentId, `${String(version)}:${String(reloads)}`);
  // A replacement file cannot inherit the old document's hidden slot.
  if (pane?.background && !access?.artifactSdk) return null;
  if (grant.loading)
    return (
      <div className="flex min-h-0 flex-1 flex-col" data-testid="file-html">
        <FileLoading />
      </div>
    );
  if (!grant.preview)
    return (
      <div className="flex min-h-0 flex-1 flex-col" data-testid="file-html">
        <FileEmptyState icon={TriangleAlert} heading="Cannot render the file" detail={grant.error} testId="file-html-error">
          <Button variant="outline" size="sm" onClick={grant.retry}>
            Retry
          </Button>
        </FileEmptyState>
      </div>
    );
  const Status = access?.trusted ? ShieldCheck : Shield;
  const scope = grant.preview.singleFile ? "loads this file only" : `loads files under ${tildify(grant.preview.scope)}`;
  const lead = pageFooterLead(page);
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="file-html">
      <PageUpdate outdated={outdated && !navigation.linked} access={access} threadId={page.thread} />
      <DedicatedHtml
        navigation={navigation}
        access={access}
        cacheTabId={pane?.tabId}
        key={`${String(version)}:${String(reloads)}`}
        url={grant.preview.url}
        scope={grant.preview.singleFile ? null : grant.preview.scope}
        name={page.title || name}
        bridge={page.bridge}
        onStale={grant.retry}
        className="min-h-0 flex-1"
        onPageErrors={setErrors}
        onOutdated={setOutdated}
        testId="file-html-frame"
        scrollKey={pageScrollKey("tab", panelKey, path)}
      />
      <div className={cn("@container/page-footer flex shrink-0 items-center gap-1.5 border-t border-cf-divider px-3 py-1 text-caption-sm", navigation.linked && "hidden")} data-testid="file-html-footer">
        <Status className="size-3 shrink-0" aria-hidden />
        <span className="min-w-0 truncate">
          <span className={cn(lead.strong && "text-cf-text")} data-testid="file-html-footer-state">
            {lead.text}
            {lead.owner && (
              <>
                {" "}
                <span className="font-medium" data-testid="file-html-footer-owner">
                  {ownerName}
                </span>
              </>
            )}
          </span>
          {!access?.artifactSdk && ` · scripts and network on · ${scope}`}
        </span>
        <div className="-my-1 ml-auto flex shrink-0 items-center gap-1.5">
          <PageTrust access={access} filePath={path} hidden={!!navigation.linked} />
          <PageErrors errors={errors} threadId={page.thread} page={page.title ? `${page.title} (${tildify(path)})` : tildify(path)} className="h-5" />
        </div>
      </div>
    </div>
  );
}
