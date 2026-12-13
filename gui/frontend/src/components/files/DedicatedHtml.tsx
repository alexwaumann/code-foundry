import { useState, type ComponentProps } from "react";
import { TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { inWails } from "@/lib/title";
import type { PageAccessView } from "@/api/page";
import { ArtifactView } from "./ArtifactView";
import { HtmlFrame } from "./HtmlFrame";
import { usePagePortAvailable } from "./pagePort";
import { FileEmptyState } from "./states";

/** Full pages in the Mac app must never execute in the shell. Only the
 * standalone development browser lacks a native window by design. */
export function DedicatedHtml({ access, cacheTabId, ...props }: Omit<ComponentProps<typeof HtmlFrame>, "onNativeFailure"> & { access?: PageAccessView | null | undefined; cacheTabId?: string | undefined }) {
  const available = usePagePortAvailable();
  const [failed, setFailed] = useState(false);
  if (!available && !inWails() && !access?.artifactSdk) return <HtmlFrame {...props} />;
  if (failed || !available) {
    return (
      <FileEmptyState icon={TriangleAlert} heading="Could not display this page"
        detail={available ? "The WebKit view stopped. Retry to reload the page." : "WebKit is unavailable in this window. You can still view the source."}
        testId="html-view-error">
        {available && <Button variant="outline" size="sm" onClick={() => { setFailed(false); }}>Retry</Button>}
      </FileEmptyState>
    );
  }
  if (access?.artifactSdk && access.path && access.artifactId && access.documentId) {
    const { path, artifactId, documentId } = access;
    return <ArtifactView key={JSON.stringify([path, artifactId, documentId])} {...props} cacheTabId={cacheTabId} path={path} artifactId={artifactId} documentId={documentId} />;
  }
  return <HtmlFrame {...props} onNativeFailure={() => { setFailed(true); }} />;
}
