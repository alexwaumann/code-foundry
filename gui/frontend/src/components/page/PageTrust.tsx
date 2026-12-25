import { useEffect, useRef, useState } from "react";
import { KeyRound, ShieldCheck, X } from "lucide-react";
import { getPageKeys, type ArtifactIdentity, type PageAccessView, type PageKeys } from "@/api/page";
import { removeArtifactCredential } from "@/api/pageCredential";
import { errorMessage } from "@/api/stream";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tip } from "@/components/ui/tooltip";
import { basename, tildify } from "@/lib/path";
import { useShellPane } from "@/shell/paneContext";
import { getUiContext } from "@/stores/context";
import { changePageTrust, pageAnswered, pageChanges, usePageAnswers } from "@/stores/pageAnswers";
import { useFileChanges } from "@/components/viewer/useTabRead";

function useTrustDecision(access: PageAccessView, close: () => void) {
  const pending = useRef(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const save = async (action: Parameters<typeof changePageTrust>[1]) => {
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    setFailed(false);
    try {
      if (await changePageTrust(access, action)) close();
      else setFailed(true);
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };
  return { saving, save, error: failed && <p role="alert" className="text-caption text-cf-error-text">Couldn’t save this decision. Review the page and try again.</p> };
}

function TrustPage({ access, compact }: { access: PageAccessView; compact: boolean }) {
  const [open, setOpen] = useState(false);
  const { saving, save, error } = useTrustDecision(access, () => { setOpen(false); });
  if (!access.trustRevision) return (
    <Tip label="Only readable HTML files up to 16 MiB can be trusted.">
      <span className="text-caption-sm text-cf-text-muted">Trust unavailable</span>
    </Tip>
  );
  return (
    <Popover modal open={open} onOpenChange={setOpen}>
      <Tip label="Trust this page" whenTruncated>
        <PopoverTrigger asChild>
          <Button size={compact ? "icon-xs" : "xs"} variant="ghost" className={compact ? "text-cf-text-muted" : "h-5 px-1 text-caption-sm"} data-testid="page-trust">
            <ShieldCheck aria-hidden /><span className={compact ? "sr-only" : ""}>Trust this page</span>
          </Button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent side={compact ? "bottom" : "top"} align="end" sideOffset={8} collisionPadding={12}
        aria-label="Trust this page?" className="flex max-h-[var(--radix-popover-content-available-height)] w-[min(24rem,calc(100vw-24px))] flex-col gap-3 overflow-y-auto p-4">
        <div>
          <h2 className="text-body font-semibold text-cf-text">Trust this page?</h2>
          <p className="mt-1 text-caption wrap-anywhere text-cf-text-muted"><bdi>{tildify(access.path)}</bdi></p>
        </div>
        <p className="text-body-sm">This file will run directly in WebKit. It can read your files, threads, projects and pull requests, and use the network. When you click in it, it can run programs and post to GitHub without asking again. Only trust it if you trust its source and the scripts it loads.</p>
        <p className="text-body-sm text-cf-text-muted">It stays trusted after any change to the file, until you stop trusting it.</p>
        {access.trustHistory === "restore" && <p className="text-body-sm text-cf-warning-text">Trusting this page again will restore its saved keys.</p>}
        {error}
        <div className="flex justify-end gap-2">
          <Button size="xs" variant="outline" disabled={saving} onClick={() => { setOpen(false); }}>Cancel</Button>
          <Button size="xs" disabled={saving} onClick={() => { void save("trust"); }}>Trust page</Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** The keys saved for the page, each removed here and nowhere else. This body exists only while the panel is open. */
function SavedKeys({ path, artifactId, documentId }: ArtifactIdentity) {
  const changes = usePageAnswers((s) => pageChanges(s, path, []));
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState<{ saved?: PageKeys; error?: string; changes: number; retry: number }>();
  const [failure, setFailure] = useState("");
  const [removing, setRemoving] = useState<{ key: string; revision: string; busy: boolean }>();
  const stale = !state || state.changes !== changes || state.retry !== retry;
  useEffect(() => {
    const controller = new AbortController();
    void getPageKeys({ path, artifactId }, getUiContext(), controller.signal).then(
      (saved) => {
        if (!controller.signal.aborted) setState({ changes, retry, saved });
      },
      (err: unknown) => {
        if (!controller.signal.aborted) setState({ changes, retry, error: errorMessage(err) });
      },
    );
    return () => { controller.abort(); };
  }, [path, artifactId, changes, retry]);

  const saved = state?.saved;
  async function remove(key: string) {
    if (!documentId || !saved || stale || removing?.busy) return;
    setRemoving({ key, revision: saved.revision, busy: true });
    setFailure("");
    try {
      const pending = await removeArtifactCredential({ path, artifactId, documentId }, key, saved.revision);
      if (pending) setFailure("The page lost access. Code Foundry will retry Keychain cleanup on the next daemon start.");
      pageAnswered(path);
    } catch {
      setFailure("Key wasn’t removed. Check the current list and try again.");
      setRetry(n => n + 1);
    } finally {
      setRemoving(undefined);
    }
  }

  if (state?.error) return (
    <div className="flex items-center gap-3 border-b border-cf-divider px-4 py-3">
      <p role="alert" className="flex-1 text-caption text-cf-error-text">{state.error}</p>
      <Button variant="outline" size="xs" disabled={stale} onClick={() => { setRetry((n) => n + 1); }}>Retry</Button>
    </div>
  );
  return (
    <>
      {failure && <p role="alert" className="px-4 pt-3 text-caption text-cf-error-text">{failure}</p>}
      {!!saved?.keys.length && (
        <ul aria-label="Saved keys" className="min-h-0 divide-y divide-cf-divider overflow-y-auto border-b border-cf-divider" aria-busy={stale || !!removing?.busy}>
          {saved.keys.map(({ key, service }) => {
            // A question asked about the page as it was before a change is dropped.
            const confirm = removing?.key === key && (removing.busy || removing.revision === saved.revision);
            return (
              <li key={key} className="flex items-center gap-3 px-4 py-3">
                <KeyRound className="size-4 shrink-0 text-cf-text-muted" aria-hidden />
                <div className="min-w-0 flex-1">
                  <div className="break-all text-body font-medium text-cf-text">{key}</div>
                  <p className="mt-0.5 text-caption wrap-anywhere text-cf-text-muted">
                    {confirm ? "Remove from Keychain?" : service ? `JSON access to ${service}` : "Saved in Keychain"}
                  </p>
                </div>
                {confirm && <Button size="xs" variant="ghost" disabled={removing.busy} onClick={() => { setRemoving(undefined); }}>Cancel</Button>}
                <Button size="xs" variant={confirm ? "destructive" : "outline"} disabled={stale || !!removing?.busy || !documentId}
                  aria-label={confirm ? `Confirm removal of ${key}` : `Remove ${key}`}
                  onClick={() => { if (confirm) void remove(key); else setRemoving({ key, revision: saved.revision, busy: false }); }}>
                  {confirm ? "Remove" : "Remove…"}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

/** The user can stop trusting any page, also one a thread created. */
function TrustControls({ access, close }: { access: PageAccessView; close: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const { saving, save, error } = useTrustDecision(access, close);
  return (
    <div className="flex shrink-0 flex-col gap-3 px-4 py-3">
      <p className="text-body-sm">{confirm
        ? "Return to the sandbox and stop access in all open views? Changes to the file won’t bring the trust back. Trusting the page again restores its saved keys."
        : "This page can read your files, threads, projects and pull requests, and use the network. When you click in it, it can run programs and post to GitHub without asking again."}</p>
      {error}
      <div className="flex items-center justify-end gap-2">
        {confirm
          ? <Button size="xs" variant="ghost" disabled={saving} onClick={() => { setConfirm(false); }}>Cancel</Button>
          : <p className="min-w-0 flex-1 text-caption text-cf-text-muted">{access.trustedByUser ? "Trusted by you" : "Created by a thread"}</p>}
        <Button size="xs" variant={confirm ? "destructive" : "outline"} disabled={saving}
          onClick={() => { if (confirm) void save("untrust"); else setConfirm(true); }}>{confirm ? "Return to sandbox" : "Stop trusting"}</Button>
      </div>
    </div>
  );
}

/** Whether a page is trusted, for the user to change. The host owns the trigger and panel: neither lives in the page. */
export function PageTrust({ access, filePath, compact = false, hidden = false }: { access: PageAccessView | null | undefined; filePath: string; compact?: boolean; hidden?: boolean }) {
  // Reuse the tab or expanded page's watch, including a symlink's spelling.
  // An edit is another document of the same page: read which one.
  useFileChanges(access?.path ? filePath : "", () => {
    if (access?.path) pageAnswered(access.path);
  }, { gone: true });
  // A CLI navigation can hide this tab without an outside click. Unmount
  // the modal (and any pending removal confirmation) with its trigger.
  const background = useShellPane()?.background;
  if (background || hidden || !access?.path || access.unavailableReason) return null;
  if (!access.trusted) return <TrustPage key={JSON.stringify([access.path, access.trustRevision])} access={access} compact={compact} />;
  if (!access.artifactId) return null;
  return <TrustedPage key={`${access.path}\u0000${access.artifactId}`} access={access} artifactId={access.artifactId} compact={compact} />;
}

function TrustedPage({ access, artifactId, compact }: { access: PageAccessView; artifactId: string; compact: boolean }) {
  const [open, setOpen] = useState(false);
  const { path, documentId } = access;
  return (
    <Popover modal open={open} onOpenChange={setOpen}>
      <Tip label="Page trust" whenTruncated>
        <PopoverTrigger asChild>
          <Button type="button" variant="ghost" size={compact ? "icon-xs" : "xs"} className={compact ? "text-cf-text-muted" : "h-5 gap-1 px-1 text-caption-sm"} data-testid="page-trusted">
            <ShieldCheck aria-hidden />
            <span className={compact ? "sr-only" : "@max-[24rem]/page-footer:sr-only"}>Page trust</span>
          </Button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent side={compact ? "bottom" : "top"} align="end" sideOffset={8} collisionPadding={12} aria-label="Page trust"
        data-testid="page-trust-panel" className="flex max-h-[min(32rem,var(--radix-popover-content-available-height))] w-[min(25rem,calc(100vw-24px))] flex-col p-0">
        <div className="flex shrink-0 items-start gap-3 border-b border-cf-divider px-4 py-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-body font-semibold text-cf-text">Page trust</h2>
            <Tip label={tildify(path)} align="start">
              <p className="mt-0.5 truncate text-caption text-cf-text-muted"><bdi>{basename(path)}</bdi></p>
            </Tip>
          </div>
          <Button aria-label="Close page trust" variant="ghost" size="icon-xs" onClick={() => { setOpen(false); }}><X aria-hidden /></Button>
        </div>
        <SavedKeys path={path} artifactId={artifactId} documentId={documentId} />
        <TrustControls key={access.trustRevision} access={access} close={() => { setOpen(false); }} />
      </PopoverContent>
    </Popover>
  );
}
