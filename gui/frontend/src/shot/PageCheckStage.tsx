import { useEffect } from "react";
import { ArtifactView } from "@/components/files/ArtifactView";
import { HtmlFrame } from "@/components/files/HtmlFrame";
import { usePreviewGrant } from "@/components/files/previewGrant";
import { pageBridge } from "@/components/files/usePageThread";
import { dirPart, fileName } from "@/lib/filePath";
import { usePageCheckStage, type PageCheckJob } from "./pageCheckRunner";

/**
 * A page check's card frame (docs/notes/page-self-check.md): the page in the frame a thread's
 * card uses (HtmlFrame, or ArtifactView for a self-contained page, as DedicatedHtml has it), acting for the check's thread with its file's storage, at the top of
 * the window, as tall as the page asks for (else the card's default). The frame's events go
 * to the check; nothing here is ever on a display.
 */
export function PageCheckStage() {
  const job = usePageCheckStage((s) => s.job);
  const height = usePageCheckStage((s) => s.height);
  if (!job) return null;
  return <CheckFrame key={job.id + "\u0000" + job.path} job={job} height={height} />;
}

function CheckFrame({ job, height }: { job: PageCheckJob; height: number }) {
  const grant = usePreviewGrant(dirPart(job.path), job.path);
  // The clock runs from the frame's start (start is once only, whatever StrictMode does).
  useEffect(() => {
    job.check.start();
  }, [job]);
  const failed = !grant.loading && !grant.preview;
  useEffect(() => {
    if (failed) job.check.fail(`Could not render this page${grant.error ? `: ${grant.error}` : ""}`);
  }, [failed, grant.error, job]);
  const preview = grant.preview;
  if (!preview) return null;
  const { path, artifactId, documentId, artifactSdk } = preview.page ?? {};
  if (artifactSdk && path && artifactId && documentId) return (
    <div className="relative flex w-screen flex-col bg-cf-surface" style={{ height }} data-testid="page-check-stage">
      <ArtifactView path={path} artifactId={artifactId} documentId={documentId} name={fileName(job.path)} check={job.check} className="min-h-0 flex-1" testId="page-check-frame" />
    </div>
  );
  return (
    <div className="w-screen bg-cf-surface" data-testid="page-check-stage">
      <HtmlFrame
        url={preview.url}
        name={fileName(job.path)}
        bridge={pageBridge(preview.page, job.threadId)}
        check={job.check}
        style={{ height }}
        testId="page-check-frame"
      />
    </div>
  );
}
