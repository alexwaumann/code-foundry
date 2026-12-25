import { useState, type ComponentProps } from "react";
import { TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { inWails } from "@/lib/title";
import type { PageAccessView } from "@/api/page";
import { ArtifactView } from "./ArtifactView";
import { HtmlFrame } from "./HtmlFrame";
import { usePagePortAvailable } from "./pagePort";
import type { usePreviewNavigation } from "./usePreviewNavigation";
import { FileEmptyState } from "@/components/viewer/states";

type FrameProps = Omit<ComponentProps<typeof HtmlFrame>, "onNativeFailure" | "previewID" | "onFollow" | "updateDismissed" | "tabId">;

type PreviewProps = FrameProps & Pick<ComponentProps<typeof HtmlFrame>, "updateDismissed" | "tabId">;

type DedicatedProps = FrameProps & {
  navigation: ReturnType<typeof usePreviewNavigation>;
  access?: PageAccessView | null | undefined;
  cacheTabId?: string | undefined;
};

/** A file change can race its new grant. A stale load failure belongs
 * only to the old entry, never to the replacement or its sandbox. */
export function DedicatedHtml(props: DedicatedProps) {
  const { access, url } = props;
  const key = JSON.stringify([access?.path, access?.artifactId, access?.documentId, access?.artifactSdk ? "sdk" : url, access?.directPreview]);
  return <PageDocument key={key} {...props} />;
}

/** Full pages in the Mac app must never execute in the shell. Only the
 * standalone development browser lacks a native window by design. */
function PageDocument({ access, cacheTabId, navigation, ...given }: DedicatedProps) {
  const props = { ...given, updateDismissed: access?.updateDismissed };
  const available = usePagePortAvailable(access?.artifactSdk ? "documents" : "addresses");
  const [failed, setFailed] = useState(false);
  if (!available && !inWails() && !access?.artifactSdk) return <HtmlFrame {...props} tabId={cacheTabId} />;
  if (failed || !available) {
    return (
      <FileEmptyState icon={TriangleAlert} heading="Could not display this page"
        detail={available ? "WebKit could not load this document. Retry to reload the page." : "WebKit is unavailable in this window. You can still view the source."}
        testId="html-view-error">
        {navigation.linked && <Button variant="outline" size="sm" onClick={() => { navigation.follow(""); setFailed(false); }}>Back to original</Button>}
        {available && <Button variant="outline" size="sm" onClick={() => { setFailed(false); }}>Retry</Button>}
      </FileEmptyState>
    );
  }
  if (access?.artifactSdk && access.path && access.artifactId && access.documentId) {
    const { path, artifactId, documentId } = access;
    return <ArtifactView {...props} cacheTabId={cacheTabId} path={path} artifactId={artifactId} documentId={documentId}
      thread={props.bridge?.kind === "trusted" ? props.bridge.thread : ""} />;
  }
  if (access?.directPreview && access.artifactId && access.path && access.documentId) {
    return <VerifiedPreview {...props} tabId={cacheTabId} navigation={navigation} previewID={access.documentId} failed={() => { setFailed(true); }} />;
  }
  return <HtmlFrame {...props} tabId={cacheTabId} onNativeFailure={() => { setFailed(true); }} />;
}

// A neighboring document is outside the verified entry. Keep its grant
// for assets, but give it a fresh opaque frame, nonce and no bridge.
function VerifiedPreview({ previewID, failed, navigation, ...props }: PreviewProps & {
  previewID: string; failed: () => void; navigation: ReturnType<typeof usePreviewNavigation>;
}) {
  const { linked, follow } = navigation;
  if (!linked) {
    return <HtmlFrame {...props} previewID={previewID} onNativeFailure={failed} onFollow={url => {
      if (localPreviewLink(props.url, url)) follow(url);
    }} />;
  }
  return (
    <>
      <div className="flex shrink-0 items-center gap-2 border-b border-cf-divider px-3 py-1 text-caption text-cf-text-muted">
        <Button variant="outline" size="xs" onClick={() => { follow(""); }}>Back to original</Button>
        Linked file · Sandboxed
      </div>
      <HtmlFrame url={linked} name="Linked file" scope={props.scope ?? null} testId={props.testId} tabId={props.tabId} className="min-h-0 flex-1"
        {...(props.onKey && { onKey: props.onKey })} onNativeFailure={failed} />
    </>
  );
}

function localPreviewLink(entry: string, next: string): boolean {
  let from: URL, to: URL;
  try { from = new URL(entry); to = new URL(next); } catch { return false; }
  if (to.origin !== from.origin || to.username || to.password || to.protocol !== "http:") return false;
  if (/^[0-9a-f]{32}\.localhost$/.test(from.hostname)) return true;
  const prefix = /^\/preview\/[^/]+\//.exec(from.pathname)?.[0];
  return !!prefix && to.pathname.startsWith(prefix);
}
