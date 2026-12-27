import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { AlertTriangle } from "lucide-react";
import { artifactActions } from "@/api/artifactActions";
import { artifactReads } from "@/api/artifactReads";
import { getArtifactDocument, type ArtifactDocument } from "@/api/page";
import { errorMessage } from "@/api/stream";
import { documentSource } from "@/components/plugin/documentSource";
import { usePageFind } from "@/components/plugin/usePageFind";
import { useThreadPrompt } from "@/components/plugin/useThreadPrompt";
import { Button } from "@/components/ui/button";
import { frameChordOf } from "@/keys/frameKeys";
import { NEEDS_UPDATE } from "@/lib/outdatedPage";
import { addPageError, documentErrorOf, type PageError } from "@/lib/pageErrors";
import { useActiveTheme } from "@/lib/theme";
import type { PageCheckTap } from "@/lib/pageCheck";
import { cn } from "@/lib/utils";
import { artifactOwner, useCacheablePage } from "@/shell/pageCache";
import { useShellPane } from "@/shell/paneContext";
import { checkedPort } from "./artifactCheck";
import { ArtifactResources } from "./artifactResources";
import { focusOwnPane, forwardFrameChord, replayKey } from "./frameInput";
import type { HtmlFrame } from "./HtmlFrame";
import { NativePage, type PageHandle, type PageMessage } from "./NativePage";
import { FileEmptyState, FileLoading } from "@/components/viewer/states";

const ThreadDialog = lazy(() => import("@/components/plugin/ThreadDialog"));

type Props = ArtifactDocument & {
  cacheTabId?: string | undefined;
  /** A page check's tap: the page stays up whatever fails, and nothing of it acts. Set for the view's life. */
  check?: PageCheckTap;
  /** The thread the page belongs to, which its actions run in: "" for none. */
  thread?: string;
} & Pick<ComponentProps<typeof HtmlFrame>, "name" | "testId" | "className" | "onKey" | "onPageErrors" | "onOutdated" | "updateDismissed">;

/** The first line of a self-contained page, with what it is written for. One without that is from an earlier version. */
const marker = /^\s*<!-- cf:artifact( v1)? -->/;
/** What a page asks the app for; the rest of its messages are about itself. */
const asks = new Set(["cf:view:read", "cf:view:watchResources", "cf:view:invoke", "cf:view:fetch", "cf:view:prefetch", "cf:view:credential", "cf:view:credentialStatus", "cf:view:credentialFetch", "cf:view:gone"]);

/** Keyed by the host's verified edition. Never fall back to the preview URL
 * on failure. Every retry creates a separate channel and document. */
export function ArtifactView({ path, artifactId, documentId, thread = "", cacheTabId, name, testId, className, onKey, onPageErrors, onOutdated, updateDismissed, check }: Props) {
  const pane = useShellPane();
  const { prompt: askThread, request: threadDialog } = useThreadPrompt();
  const hidden = !!pane?.background;
  const paneId = pane?.paneId ?? null;
  const [retry, setRetry] = useState(0);
  const [entry, setEntry] = useState<{ source: string; before: number; outdated: boolean } | { error: string }>();
  const session = useRef<{ port: PageHandle; resources: ArtifactResources; checked?: ReturnType<typeof checkedPort> | undefined } | null>(null);
  const [ready, setReady] = useState<PageHandle | null>(null);
  // The page asked to keep working while its tab is hidden.
  const [background, setBackground] = useState(false);
  // Only a ready full tab may be retained. An expanded conversation page
  // has no tab of its own and is disposed with its viewer.
  const active = useCacheablePage(cacheTabId ?? "", cacheTabId && entry && "source" in entry ? ready?.evict : undefined,
    background ? artifactOwner : undefined);
  const lastChord = useRef(0);
  const theme = useActiveTheme();

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void getArtifactDocument({ path, artifactId, documentId }, signal).then(bytes => {
      if (signal.aborted) return;
      const html = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      const [first, written] = marker.exec(html) ?? [];
      if (!first) throw new Error("This document has changed.");
      const source = documentSource(html, { artifact: true, outdated: !written });
      setEntry({ source, before: source.slice(0, -html.length).split("\n").length - 1, outdated: !written });
    }).catch((error: unknown) => {
      if (signal.aborted) return;
      setEntry({ error: errorMessage(error) });
      check?.fail(`Could not render this page: ${errorMessage(error)}`);
    });
    return () => { controller.abort(); };
  }, [path, artifactId, documentId, retry, check]);

  // The uncaught failures this document survived.
  const errors = useRef<readonly PageError[]>([]);
  const errorsRef = useRef(onPageErrors);
  useEffect(() => { errorsRef.current = onPageErrors; });
  const report = useCallback((list: readonly PageError[]) => {
    if (list.length === 0 && errors.current.length === 0) return;
    errors.current = list;
    errorsRef.current?.(list);
  }, []);
  const before = entry && "before" in entry ? entry.before : 0;
  const attach = useCallback((port: PageHandle | null) => {
    session.current?.resources.close();
    setBackground(false);
    const document = { path, artifactId, documentId };
    // Trust that came back before its streams ended starts the page over. One that
    // did not, or an edit, arrives with a new grant, which replaces this view.
    const lost = () => {
      const started = session.current;
      void getArtifactDocument(document, AbortSignal.timeout(15000)).then(() => {
        if (!started || session.current !== started) return;
        setEntry(undefined);
        setRetry(n => n + 1);
      }, () => {});
    };
    const checked = port && check ? checkedPort(port, check, { entry: name, before }) : undefined;
    checked?.attach();
    session.current = port ? { port, checked, resources: new ArtifactResources(document, checked?.port ?? port, lost, { prompt: askThread, thread }) } : null;
    setReady(null);
    report([]);
  }, [path, artifactId, documentId, thread, askThread, report, check, name, before]);
  useLayoutEffect(() => {
    session.current?.resources.setHidden(hidden, active);
  }, [hidden, active, ready]);
  useEffect(() => {
    if (!ready || session.current?.port !== ready) return;
    ready.post({
      type: "cf:view:snapshot", instance: "artifact", version: 1, model: {},
      theme: theme.slots, scheme: theme.scheme,
      reads: artifactReads, commands: artifactActions, actions: [], requests: [],
      ...(check && { capture: true }),
    }, "*");
  }, [ready, theme, check]);

  const own = useId();
  const box = useRef<HTMLDivElement>(null);
  const find = usePageFind({ id: cacheTabId ?? own, fills: !!cacheTabId, port: check ? null : ready, box, paneId, on: !hidden });

  const outdated = !!entry && "outdated" in entry && entry.outdated;
  const outdatedRef = useRef(onOutdated);
  useEffect(() => { outdatedRef.current = onOutdated; });
  useEffect(() => () => { outdatedRef.current?.(false); }, []);
  const fail = (reason?: string) => {
    if (check) {
      check.fail(`Could not render this page: ${reason ?? "it stopped"}`);
      return;
    }
    // What it imports may be gone.
    if (outdated) onOutdated?.(true);
    setEntry({ error: "The artifact stopped. Retry to reload it." });
  };
  function receive({ origin, data }: PageMessage) {
    const current = session.current;
    if (!current || origin !== "null" || typeof data !== "object" || !data) return;
    const { port } = current;
    const msg = data as Record<string, unknown>;
    if (current.checked?.hear(msg)) return;
    if (find.hear(msg)) return;
    if (msg.type === "cf:view:ready") setReady(port);
    else if (msg.type === "cf:view:failed") fail();
    else if (msg.type === "cf:view:background") setBackground(true);
    else if (msg.type === "cf:view:error") {
      const error = documentErrorOf(msg);
      if (error) report(addPageError(errors.current, error));
    } else {
      if (outdated && asks.has(String(msg.type))) {
        onOutdated?.(true);
        if (msg.type === "cf:view:invoke" && !updateDismissed) {
          port.post({ type: "cf:view:response", id: msg.id, result: NEEDS_UPDATE }, "*");
          return;
        }
      }
      current.resources.receive(msg);
      if (hidden) return;
      const chord = frameChordOf(data);
      if (chord && port.present() && !find.chord(chord)) forwardFrameChord(chord, paneId, lastChord, key => {
        port.focusShell();
        replayKey(port.element, key);
      }, { escape: onKey, vouched: port.vouched() });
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
    <div ref={box} className={cn("relative flex w-full flex-col", className)} data-testid={testId + "-box"}>
      {find.bar}
      <div className="relative min-h-0 flex-1">
        <NativePage
          srcDoc={entry.source} name={name} testId={testId} backgrounded={hidden} blocked={!ready || !!threadDialog}
          scheme={theme.scheme} background={theme.slots["--cf-surface"] ?? "Canvas"}
          attach={attach} onMessage={receive} onLoad={() => { check?.loaded(); }} onEnter={() => { find.entered(); focusOwnPane(paneId); }} onFailed={fail}
        />
        {/* The native page has nothing to draw while a remote script holds it up. */}
        {!ready && <div className="absolute inset-0 flex bg-cf-surface"><FileLoading /></div>}
      </div>
      {!hidden && threadDialog && <Suspense fallback={null}><ThreadDialog {...threadDialog} /></Suspense>}
    </div>
  );
}
