import { useState, type ComponentProps } from "react";
import { TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { inWails } from "@/lib/title";
import { HtmlFrame } from "./HtmlFrame";
import { usePagePortAvailable } from "./pagePort";
import { FileEmptyState } from "./states";

/** Full pages in the Mac app must never execute in the shell. Only the
 * standalone development browser lacks a native window by design. */
export function DedicatedHtml(props: Omit<ComponentProps<typeof HtmlFrame>, "onNativeFailure">) {
  const available = usePagePortAvailable();
  const [failed, setFailed] = useState(false);
  if (!available && !inWails()) return <HtmlFrame {...props} />;
  if (failed || !available) {
    return (
      <FileEmptyState icon={TriangleAlert} heading="Could not display this page"
        detail={available ? "The WebKit view stopped. Retry to reload the page." : "WebKit is unavailable in this window. You can still view the source."}
        testId="html-view-error">
        {available && <Button variant="outline" size="sm" onClick={() => { setFailed(false); }}>Retry</Button>}
      </FileEmptyState>
    );
  }
  return <HtmlFrame {...props} onNativeFailure={() => { setFailed(true); }} />;
}
