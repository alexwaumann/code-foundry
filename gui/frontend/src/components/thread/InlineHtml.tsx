import { memo, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronRight, Code, FileCode, LoaderCircle, PanelRight, RotateCw, TriangleAlert, X, type LucideIcon } from "lucide-react";
import type { ThreadItemView } from "@/api/thread";
import { readFile } from "@/api/files";
import { ArtifactPermissions } from "@/components/files/ArtifactPermissions";
import { CodeBody } from "@/components/files/CodeBody";
import { DedicatedHtml } from "@/components/files/DedicatedHtml";
import { usePreviewNavigation } from "@/components/files/usePreviewNavigation";
import { usePageConsent } from "@/components/files/usePageConsent";
import { PageConsentBand } from "@/components/files/PageConsentBand";
import { PageErrors } from "@/components/files/PageErrors";
import { usePreviewGrant, type PreviewGrant } from "@/components/files/previewGrant";
import { pageStoragePath, usePageThread } from "@/components/files/usePageThread";
import { useFileChanges, useTabRead } from "@/components/files/useTabRead";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/ui/tooltip";
import { SHELL_GAP } from "@/design/tokens";
import { inlinePage, type InlinePage } from "@/lib/inlinePage";
import type { PageError } from "@/lib/pageErrors";
import { tildify } from "@/lib/path";
import type { HtmlNode } from "@/lib/threadTimeline";
import { cn } from "@/lib/utils";
import { openFileInPanel } from "@/stores/filePanel";
import {
  closePageModal,
  openPageModal,
  setPageModalSource,
  usePageModal,
  useThreadItem,
  type PageModalState,
} from "@/stores/thread";
import { useThreadsStore } from "@/stores/threads";
import { PaneOverlayContext, useThreadCtx } from "./context";
import { ReplyVisual } from "./ReplyVisual";

/** Only an explicit Open mounts a Page. A visual owns no file or preview grant. */
export const HtmlRow = memo(function HtmlRow({ node }: { node: HtmlNode }) {
  const { threadId } = useThreadCtx();
  const scope = useContext(PaneOverlayContext);
  const item = useThreadItem(threadId, node.id);
  if (item?.kind !== "html") return null;
  if (item.markup) return <ReplyVisual id={item.id} markup={item.markup} label={item.title} />;
  const page = inlinePage(item);
  return (
    <div data-testid="thread-html" data-item={node.id}>
      <Tip label={tildify(page.abs)}>
        <button
          type="button"
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-body text-cf-text hover:bg-cf-control-hover"
          data-testid="thread-html-row"
          data-page={page.abs}
          onClick={() => { if (scope) openPageModal(scope, threadId, node.id, false); }}
        >
          <FileCode className="size-4 shrink-0 text-cf-text-muted" aria-hidden />
          <span className="truncate font-medium">{page.title || page.name}</span>
          <span className="text-caption text-cf-text-muted">Page</span>
          <span className="ml-auto flex items-center gap-1 text-link">Open<ChevronRight className="size-3.5" aria-hidden /></span>
        </button>
      </Tip>
    </div>
  );
});

function PageFallback({ page, grant, version }: { page: InlinePage; grant: PreviewGrant; version: number }) {
  if (grant.loading) return <LoaderCircle className="m-auto size-4 animate-spin" aria-label="Loading" />;
  return <>
    {!grant.preview && <div className="flex items-start gap-2 border-b border-cf-border bg-cf-warning-surface px-3 py-2 text-caption t-amber" data-testid="thread-html-failed" role="status">
      <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
      <span>Could not render this page.</span>
      <span className="min-w-0 text-cf-text-muted">{grant.error}</span>
    </div>}
    <SourceView page={page} height={grant.preview ? 2000 : 240} version={version} />
  </>;
}

/** The file read-only as code (the File tab's code view), or why it cannot be read. */
function SourceView({ page, height, version }: { page: InlinePage; height: number; version: number }) {
  const read = useTabRead(`${page.abs}\u0000${String(version)}`, (signal) => readFile(page.baseDir, page.path, undefined, signal));
  const text = read.data?.text ?? null;
  const lines = useMemo(() => (text === null ? 0 : text.split("\n").length), [text]);
  let body: ReactNode;
  if (read.data === null && read.error === null) body = <LoaderCircle className="m-3 size-4 animate-spin text-cf-text-muted" aria-label="Loading" />;
  else if (text === null) {
    const why = read.error ?? (read.data?.notFound ? `no file at ${tildify(page.abs)}` : "it is not a text file");
    body = <p className="px-3 py-2 text-caption text-cf-text-muted">The source cannot be read either: {why}</p>;
  } else body = <CodeBody name={page.name} text={text} lines={lines} />;
  return (
    <div className="flex min-h-0 flex-col" style={text === null ? undefined : { height }} data-testid="thread-html-source">
      {body}
    </div>
  );
}

/** An edge action of the strip, with its tooltip. A disabled one keeps its tooltip (aria-disabled). */
function Action({ label, icon: Icon, onClick, pressed, disabled, testId }: { label: string; icon: LucideIcon; onClick?: () => void; pressed?: boolean; disabled?: boolean; testId: string }) {
  return (
    <Tip label={label}>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        className={cn("text-cf-text-muted", pressed && "bg-cf-control-hover text-cf-text", disabled && "cursor-default opacity-50 hover:bg-transparent hover:text-cf-text-muted")}
        aria-label={label}
        aria-pressed={pressed}
        aria-disabled={disabled || undefined}
        data-testid={testId}
        onClick={disabled ? undefined : onClick}
      >
        <Icon aria-hidden />
      </Button>
    </Tip>
  );
}

/** The strip over the page: its path (the directory muted), then the actions. */
function Strip({ page, children }: { page: InlinePage; children: ReactNode }) {
  return (
    <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-cf-border bg-cf-surface-sunken pr-1 pl-3.5 text-cf-text-muted dark:bg-cf-text/4" data-testid="thread-html-strip">
      <FileCode className="size-3.5 shrink-0" aria-hidden />
      <span className="mono min-w-0 flex-1 truncate text-caption" data-testid="thread-html-path">
        {page.dir && <span>{page.dir}/</span>}
        <span className="text-cf-text/85">{page.name}</span>
      </span>
      {children}
    </div>
  );
}

/** Page controls stay outside the document. */
function Actions({
  threadId,
  page,
  errors,
  onAsk,
  onReload,
  source,
  onSource,
  failed,
}: {
  threadId: string;
  page: InlinePage;
  errors: readonly PageError[];
  onAsk?: () => void;
  onReload: () => void;
  source: boolean;
  onSource: () => void;
  failed: boolean;
}) {
  const project = useThreadsStore((s) => s.byId[threadId]?.projectId ?? "");
  const label = page.title ? `${page.title} (${tildify(page.abs)})` : tildify(page.abs);
  return (
    <>
      <PageErrors errors={errors} threadId={threadId} page={label} onAsk={onAsk} />
      <Action
        label="Open in a tab"
        icon={PanelRight}
        onClick={() => {
          openFileInPanel(`thread:${threadId}`, { project, base: page.baseDir, path: page.abs });
        }}
        testId="thread-html-panel"
      />
      <Action label="Reload page" icon={RotateCw} disabled={source} onClick={onReload} testId="thread-html-reload" />
      <Action label={source ? "Show page" : "Show source"} icon={Code} pressed={source} disabled={failed} onClick={onSource} testId="thread-html-source-toggle" />
    </>
  );
}

/** The directory a page's grant serves, whose files its frame watches; null for a one-file grant (or none yet). */
function grantScope(grant: PreviewGrant): string | null {
  return grant.preview && !grant.preview.singleFile ? grant.preview.scope : null;
}

/**
 * Reload: asks the daemon for the page's grant again and, once it answered, loads the page
 * again as written (the frame up meanwhile stays). So a card whose file was deleted or moved,
 * or whose checkout went, says so ("Could not render this page") instead of showing the
 * preview's bare 404, and one that could not render recovers once the file is back
 * (docs/notes/page-frame-states.md).
 */
function useReload(grant: PreviewGrant, setVersion: (f: (v: number) => number) => void): () => void {
  const [asked, setAsked] = useState<{ preview: PreviewGrant["preview"]; error: string | null } | null>(null);
  if (asked && (grant.preview !== asked.preview || grant.error !== asked.error)) {
    setAsked(null);
    setVersion((v) => v + 1);
  }
  return () => {
    setAsked({ preview: grant.preview, error: grant.error });
    grant.retry();
  };
}

/** The viewer outlives its virtualized row and stays scoped to its pane. */
export function PaneOverlay({ scope, threadId, children }: { scope: string; threadId: string; children: ReactNode }) {
  const modal = usePageModal(scope);
  return (
    <PaneOverlayContext.Provider value={scope}>
      {children}
      {modal && <PageModal key={`${modal.thread}:${modal.id}`} scope={scope} threadId={threadId} modal={modal} />}
    </PaneOverlayContext.Provider>
  );
}

/**
 * The open page. Nothing until its thread's log is here (back on a thread whose log was let
 * go); its item leaving the log shuts it in the store (stores/thread.ts applyWatchBatch).
 */
function PageModal({ scope, threadId, modal }: { scope: string; threadId: string; modal: PageModalState }) {
  const item = useThreadItem(modal.thread, modal.id);
  if (modal.thread !== threadId || item?.kind !== "html" || !item.path) return null;
  return <PageModalBox scope={scope} threadId={threadId} item={item} source={modal.source} />;
}

function PageModalBox({ scope, threadId, item, source }: { scope: string; threadId: string; item: Extract<ThreadItemView, { kind: "html" }>; source: boolean }) {
  const page = useMemo(() => inlinePage(item), [item]);
  const grant = usePreviewGrant(page.baseDir, page.path);
  const [version, setVersion] = useState(0);
  const [errors, setErrors] = useState<readonly PageError[]>([]);
  const reload = useReload(grant, setVersion);
  const fullPage = usePageThread(page.abs, undefined, grant.preview);
  const bridge = usePageConsent(fullPage.access?.trustState === "manual" ? fullPage.access : null);
  const navigation = usePreviewNavigation(grant.preview?.page?.documentId, `${String(version)}:${String(source)}`);
  useFileChanges(page.abs, () => {
    if (!grant.loading && !grant.preview) grant.retry();
    setVersion((v) => v + 1);
  });
  const close = () => {
    closePageModal(scope);
  };
  return (
    <Lightbox onClose={close} returnFocus={(pane) => pane?.querySelector<HTMLElement>(`[data-testid="thread-html"][data-item="${CSS.escape(item.id)}"] [data-testid="thread-html-row"]`) ?? null}>
      <Strip page={page}>
        <ArtifactPermissions access={grant.preview?.page} filePath={page.abs} compact hidden={!!navigation.linked} />
        <Actions
          threadId={threadId}
          page={page}
          errors={errors}
          onAsk={close}
          onReload={reload}
          source={source}
          onSource={() => {
            setPageModalSource(scope, !source);
          }}
          failed={!grant.loading && !grant.preview}
        />
        <Button type="button" variant="ghost" size="xs" className="ml-1 text-cf-text-muted" data-lightbox-close data-testid="thread-html-close" onClick={close}>
          <X aria-hidden />
          Close
        </Button>
      </Strip>
      {!source && !navigation.linked && bridge.asking && <PageConsentBand busy={bridge.answering} onAnswer={bridge.answer} />}
      {grant.preview && !source ? (
        <DedicatedHtml
          key={version}
          navigation={navigation}
          access={grant.preview.page}
          url={grant.preview.url}
          scope={grantScope(grant)}
          name={page.title || page.name}
          thread={grant.preview.page?.trustState || grant.preview.page?.consent === "unavailable" ? null : threadId}
          {...(grant.preview.page?.trustState && {
            page: fullPage.bridge, pagePath: grant.preview.page.path, onStale: grant.retry, onAsk: bridge.ask,
          })}
          storagePath={pageStoragePath(grant.preview.page)}
          className="min-h-0 flex-1"
          onPageErrors={setErrors}
          onKey={close}
          testId="thread-html-lightbox-frame"
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-auto">
          <PageFallback page={page} grant={grant} version={version} />
        </div>
      )}
    </Lightbox>
  );
}

/**
 * The page over the thread pane's body (the conversation and its composer; not its header,
 * the sidebar or the other panes, which stay usable), dimming it; Esc (pressed in that body,
 * or with nothing focused), Close or a click on the dimmed edge closes it, and its frame
 * goes with it. Opening moves focus to Close, not
 * the frame: keys inside the frame never reach the app (it is another document), so ⌘[ works
 * only while focus is outside it; Close stays one click or Tab away. Esc inside the frame
 * closes it too when the page loads /cf/bridge.js and nothing in the page consumed it: the
 * bridge forwards it as `cf:key` and the lightbox's frame (never the card's) hears it
 * (docs/notes/page-library-fixes-b.md). Closing returns focus to the original Page link.
 */
function Lightbox({ onClose, returnFocus, children }: { onClose: () => void; returnFocus: (pane: HTMLElement | null) => HTMLElement | null; children: ReactNode }) {
  const close = useRef(onClose);
  const back = useRef(returnFocus);
  const root = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    close.current = onClose;
    back.current = returnFocus;
  });
  useEffect(() => {
    const pane = root.current?.parentElement ?? null;
    box.current?.querySelector<HTMLElement>("[data-lightbox-close]")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Only a press in the pane it covers, or with nothing focused: the bottom terminal, the
      // other panes and a layer opened over the app keep their own Escape.
      const t = e.target;
      if (t instanceof Element && t !== document.body && t !== document.documentElement && !pane?.contains(t)) return;
      e.preventDefault();
      e.stopPropagation();
      close.current();
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      // Not "what had focus before": WebKit does not focus a button on click. Only while the
      // pane is still there (closing, not leaving the thread).
      if (pane?.isConnected) back.current(pane)?.focus();
    };
  }, []);
  return (
    <div
      ref={root}
      className="absolute inset-y-0 right-[var(--ti-inset,0px)] left-0 z-40 bg-black/55"
      data-testid="thread-html-lightbox"
      data-page-dialog=""
      role="dialog"
      aria-label="Page"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close.current();
      }}
    >
      <div
        ref={box}
        className="absolute flex flex-col overflow-hidden rounded-pane border border-cf-border-strong bg-cf-surface-raised shadow-2xl"
        style={{ inset: SHELL_GAP }}
        data-testid="thread-html-lightbox-box"
      >
        {children}
      </div>
    </div>
  );
}
