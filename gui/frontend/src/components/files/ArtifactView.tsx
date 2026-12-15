import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentProps } from "react";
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
import { addPageError, documentErrorOf, type PageError } from "@/lib/pageErrors";
import { useActiveTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { artifactOwner, useCacheablePage } from "@/shell/pageCache";
import { useShellPane } from "@/shell/paneContext";
import { ArtifactPromptDialog } from "./ArtifactPromptDialog";
import { artifactSources } from "./artifactResources";
import { ArtifactSession, type ArtifactPrompt } from "./artifactSession";
import { focusOwnPane, forwardFrameChord, replayKey } from "./frameInput";
import type { HtmlFrame } from "./HtmlFrame";
import { NativePage, type PageHandle, type PageMessage } from "./NativePage";
import { FileEmptyState, FileLoading } from "./states";

const ThreadDialog = lazy(() => import("@/components/plugin/ThreadDialog"));

type Props = ArtifactDocument & { cacheTabId?: string | undefined } & Pick<ComponentProps<typeof HtmlFrame>, "name" | "testId" | "className" | "onKey" | "onPageErrors">;

/** Keyed by the host's verified edition. Never fall back to the preview URL
 * on failure. Every retry creates a separate channel and document. */
export function ArtifactView({ path, artifactId, documentId, cacheTabId, name, testId, className, onKey, onPageErrors }: Props) {
  const pane = useShellPane();
  const { prompt: askThread, request: threadDialog } = useThreadPrompt();
  const hidden = !!pane?.background;
  const paneId = pane?.paneId ?? null;
  const [retry, setRetry] = useState(0);
  const [entry, setEntry] = useState<{ source: string } | { error: string }>();
  const [prompt, setPrompt] = useState<ArtifactPrompt | null>(null);
  const session = useRef<ArtifactSession | null>(null);
  const [ready, setReady] = useState<PageHandle | null>(null);
  const [approved, setApproved] = useState(false);
  // Only a ready full tab may be retained. An expanded conversation page
  // has no tab of its own and is disposed with its viewer.
  const active = useCacheablePage(cacheTabId ?? "", cacheTabId && entry && "source" in entry ? ready?.evict : undefined,
    approved ? artifactOwner : undefined);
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

  // The uncaught failures this document survived.
  const errors = useRef<readonly PageError[]>([]);
  const errorsRef = useRef(onPageErrors);
  useEffect(() => { errorsRef.current = onPageErrors; });
  const report = useCallback((list: readonly PageError[]) => {
    if (list.length === 0 && errors.current.length === 0) return;
    errors.current = list;
    errorsRef.current?.(list);
  }, []);
  const attach = useCallback((port: PageHandle | null) => {
    session.current?.close();
    setApproved(false);
    session.current = port ? new ArtifactSession({ path, artifactId, documentId }, port, setPrompt, askThread, setApproved) : null;
    setReady(null);
    report([]);
  }, [path, artifactId, documentId, askThread, report]);
  useLayoutEffect(() => {
    session.current?.setHidden(hidden, active);
  }, [hidden, active, ready]);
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
    if (!current || origin !== "null" || typeof data !== "object" || !data) return;
    const { port } = current;
    const msg = data as Record<string, unknown>;
    // A script can request its startup batch before DOMContentLoaded.
    if (msg.type === "cf:view:ready") setReady(port);
    else if (msg.type === "cf:view:failed") fail();
    else if (msg.type === "cf:view:permissions") current.request(msg.id, msg.groups);
    else if (msg.type === "cf:view:error") {
      const error = documentErrorOf(msg);
      if (error) report(addPageError(errors.current, error));
    } else {
      current.resources.receive(msg);
      if (hidden) return;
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
  if (hidden && (!cacheTabId || !ready)) return null;
  return (
    <div className={cn("relative w-full", className)} data-testid={testId + "-box"}>
      <NativePage
        srcDoc={entry.source} name={name} testId={testId} backgrounded={hidden} blocked={!ready || !!prompt || !!threadDialog}
        scheme={theme.scheme} background={theme.slots["--cf-surface"] ?? "Canvas"}
        attach={attach} onMessage={receive} onLoad={() => {}} onEnter={() => { focusOwnPane(paneId); }} onFailed={fail}
      />
      {/* The native page has nothing to draw while a remote script holds it up. */}
      {!ready && <div className="absolute inset-0 flex bg-cf-surface"><FileLoading /></div>}
      {!hidden && threadDialog && <Suspense fallback={null}><ThreadDialog {...threadDialog} /></Suspense>}
      {!hidden && prompt && <ArtifactPromptDialog path={path} prompt={prompt} />}
    </div>
  );
}
