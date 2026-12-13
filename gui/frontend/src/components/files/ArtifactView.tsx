import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ComponentProps } from "react";
import { AlertTriangle } from "lucide-react";
import { artifactActions } from "@/api/artifactActions";
import type { ArtifactDocument } from "@/api/artifactPermissions";
import { artifactReads } from "@/api/artifactReads";
import { getArtifactDocument } from "@/api/page";
import { errorMessage } from "@/api/stream";
import { documentSource } from "@/components/plugin/documentSource";
import { useThreadPrompt } from "@/components/plugin/useThreadPrompt";
import { Button } from "@/components/ui/button";
import { frameChordOf } from "@/keys/frameKeys";
import { useActiveTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { useShellPane } from "@/shell/paneContext";
import { ArtifactPromptDialog } from "./ArtifactPromptDialog";
import { artifactSources } from "./artifactResources";
import { ArtifactSession, type ArtifactPrompt } from "./artifactSession";
import { focusOwnPane, forwardFrameChord, replayKey } from "./frameInput";
import type { HtmlFrame } from "./HtmlFrame";
import { NativePage, type PageHandle, type PageMessage } from "./NativePage";
import { FileEmptyState, FileLoading } from "./states";

const ThreadDialog = lazy(() => import("@/components/plugin/ThreadDialog"));

type Props = ArtifactDocument & Pick<ComponentProps<typeof HtmlFrame>, "name" | "testId" | "className" | "onKey">;

/** Keyed by the host's verified edition. Never fall back to the preview URL
 * on failure. Every retry creates a separate channel and document. */
export function ArtifactView({ path, artifactId, documentId, name, testId, className, onKey }: Props) {
  const pane = useShellPane();
  const { prompt: askThread, request: threadDialog } = useThreadPrompt();
  const hidden = !!pane?.background;
  const paneId = pane?.paneId ?? null;
  const [retry, setRetry] = useState(0);
  const [entry, setEntry] = useState<{ source: string } | { error: string }>();
  const [prompt, setPrompt] = useState<ArtifactPrompt | null>(null);
  const session = useRef<ArtifactSession | null>(null);
  const [ready, setReady] = useState<PageHandle | null>(null);
  const lastChord = useRef(0);
  const theme = useActiveTheme();

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void getArtifactDocument({ path, artifactId, documentId }, signal).then(bytes => {
      if (signal.aborted) return;
      const html = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      if (!html.trimStart().startsWith("<!-- cf:artifact -->")) throw new Error("This document has changed.");
      setEntry({ source: documentSource(html, { artifact: true }) });
    }).catch((error: unknown) => {
      if (!signal.aborted) setEntry({ error: errorMessage(error) });
    });
    return () => { controller.abort(); };
  }, [path, artifactId, documentId, retry]);

  const attach = useCallback((port: PageHandle | null) => {
    session.current?.close();
    session.current = port ? new ArtifactSession({ path, artifactId, documentId }, port, setPrompt, askThread) : null;
    setReady(null);
  }, [path, artifactId, documentId, askThread]);
  useEffect(() => {
    if (!ready || session.current?.port !== ready) return;
    ready.post({
      type: "cf:view:snapshot", instance: "artifact", version: 1, model: {},
      theme: theme.slots, scheme: theme.scheme,
      reads: artifactReads, commands: artifactActions, actions: [], requests: [], events: artifactSources,
    }, "*");
  }, [ready, theme]);

  const fail = () => { setEntry({ error: "The artifact stopped. Retry to reload it." }); };
  function receive({ origin, data }: PageMessage) {
    const current = session.current;
    if (!current || hidden || origin !== "null" || typeof data !== "object" || !data) return;
    const { port } = current;
    const msg = data as Record<string, unknown>;
    // A script can request its startup batch before DOMContentLoaded.
    if (msg.type === "cf:view:ready") setReady(port);
    else if (msg.type === "cf:view:failed") fail();
    else if (msg.type === "cf:view:permissions") current.request(msg.id, msg.groups);
    else {
      current.resources.receive(msg);
      const chord = frameChordOf(data);
      if (chord && port.present()) forwardFrameChord(chord, paneId, lastChord, key => {
        port.focusShell();
        replayKey(port.element, key);
      }, onKey);
    }
  }

  if (!entry) return <FileLoading />;
  if ("error" in entry) return (
    <FileEmptyState icon={AlertTriangle} heading="Could not open this artifact" detail={entry.error} testId="artifact-error">
      <Button variant="outline" size="sm" onClick={() => { setEntry(undefined); setRetry(n => n + 1); }}>Retry</Button>
    </FileEmptyState>
  );
  if (hidden) return null;
  return (
    <div className={cn("relative w-full", className)} data-testid={testId + "-box"}>
      <NativePage
        srcDoc={entry.source} name={name} testId={testId} blocked={!ready || !!prompt || !!threadDialog}
        scheme={theme.scheme} background={theme.slots["--cf-surface"] ?? "Canvas"}
        attach={attach} onMessage={receive} onLoad={() => {}} onEnter={() => { focusOwnPane(paneId); }} onFailed={fail}
      />
      {threadDialog && <Suspense fallback={null}><ThreadDialog {...threadDialog} /></Suspense>}
      {prompt && <ArtifactPromptDialog path={path} prompt={prompt} />}
    </div>
  );
}
