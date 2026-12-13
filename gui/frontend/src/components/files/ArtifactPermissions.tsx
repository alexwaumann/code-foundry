import { useEffect, useId, useRef, useState } from "react";
import { KeyRound, Settings2, X } from "lucide-react";
import { getArtifactReview, type ArtifactIdentity, type ArtifactPermission, type ArtifactReview } from "@/api/artifactPermissions";
import { removeArtifactCredential } from "@/api/pageCredential";
import type { PageAccessView } from "@/api/page";
import { errorMessage } from "@/api/stream";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { Tip } from "@/components/ui/tooltip";
import { basename, tildify } from "@/lib/path";
import { useShellPane } from "@/shell/paneContext";
import { runCommandForResult } from "@/stores/commands";
import { getUiContext } from "@/stores/context";
import { pageAnswered, pageChanges, usePageAnswers } from "@/stores/pageAnswers";
import { ManualTrustControls, TrustPage } from "./PageTrust";
import { useFileChanges } from "./useTabRead";
import { permissionTitles } from "./permissionTitles";

function PermissionRow({ group, busy, change }: { group: ArtifactPermission; busy: boolean; change: (name: string, allow: boolean) => void }) {
  const detail = useId();
  const title = permissionTitles[group.name] ?? group.name;
  const allowed = group.decision === "allow";
  return (
    <li className="flex items-start gap-4 px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="text-body font-medium text-cf-text">{title}</div>
        <p className="mt-0.5 text-caption text-cf-text-muted first-letter:uppercase" id={detail}>{group.description}.</p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <span className="text-caption text-cf-text-muted" aria-hidden>{allowed ? "Allowed" : "Denied"}</span>
        <Switch aria-label={title} aria-describedby={detail} checked={allowed} aria-disabled={busy} onCheckedChange={(on) => { if (!busy) change(group.name, on); }} />
      </div>
    </li>
  );
}

// This body exists only while open. Page events, including reconnects,
// invalidate even a review opened from a different tab or a path alias.
function PermissionsBody({ path, artifactId, documentId }: ArtifactIdentity) {
  const changes = usePageAnswers((s) => pageChanges(s, path, []));
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState<{ review?: ArtifactReview; error?: string; changes: number; retry: number }>();
  const [failure, setFailure] = useState("");
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState<{ key: string; revision: string }>();
  const writing = useRef(false);
  const stale = !state || state.changes !== changes || state.retry !== retry;
  useEffect(() => {
    const controller = new AbortController();
    void getArtifactReview({ path, artifactId, documentId }, getUiContext(), controller.signal).then(
      (review) => {
        if (!controller.signal.aborted) setState({ changes, retry, review });
      },
      (err: unknown) => {
        if (!controller.signal.aborted) setState({ changes, retry, error: errorMessage(err) });
      },
    );
    return () => { controller.abort(); };
  }, [path, artifactId, documentId, changes, retry]);

  const review = state?.review;
  async function remove(key: string) {
    if (!documentId || !review || writing.current || stale || removing?.revision !== review.revision || removing.key !== key) return;
    writing.current = true;
    setSaving(true);
    setFailure("");
    try {
      const pending = await removeArtifactCredential({ path, artifactId, documentId }, key, review.revision);
      if (pending) setFailure("The artifact lost access. Code Foundry will retry Keychain cleanup on the next daemon start.");
      pageAnswered(path);
    } catch {
      setFailure("Credential wasn’t removed. Check the current list and try again.");
      setRetry(n => n + 1);
    } finally {
      writing.current = false;
      setRemoving(undefined);
      setSaving(false);
    }
  }

  async function change(name: string, allow: boolean) {
    if (!review || writing.current || stale) return;
    writing.current = true;
    setSaving(true);
    setFailure("");
    try {
      const result = await runCommandForResult("page.permissions.set", {
        path, artifact: artifactId, revision: review.revision, [allow ? "allow" : "deny"]: name,
      }, { inView: true, expected: () => true });
      if (result) {
        // Invalidate the other open copies even before the daemon event arrives.
        pageAnswered(path);
      } else {
        // A concurrent edit or another window can invalidate the review.
        // Never replay an old click against the newer revision.
        setFailure("Change wasn’t saved. Check the current permissions and try again.");
        setRetry((n) => n + 1);
      }
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }

  if (state?.error) return (
    <div className="flex items-center gap-3 px-4 py-3">
      <p role="alert" className="flex-1 text-caption text-cf-error-text">{state.error}</p>
      <Button variant="outline" size="xs" disabled={stale} onClick={() => { setRetry((n) => n + 1); }}>Retry</Button>
    </div>
  );
  if (!review) return <p role="status" className="px-4 py-3 text-caption">Checking permissions…</p>;
  return (
    <>
      {failure && <p role="alert" className="px-4 pt-3 text-caption text-cf-error-text">{failure}</p>}
      {review.groups.length === 0 && !review.credentialKeys?.length ? (
        <p className="px-4 py-4 text-body-sm text-cf-text-muted">No permissions saved for this artifact.</p>
      ) : (
        <ul className="min-h-0 divide-y divide-cf-divider overflow-y-auto" aria-busy={stale || saving}>
          {review.groups.map((group) => <PermissionRow key={group.name} group={group} busy={stale || saving} change={(name, on) => { void change(name, on); }} />)}
          {review.credentialKeys?.map(key => {
            const origin = review.credentialServices && Object.hasOwn(review.credentialServices, key) ? review.credentialServices[key] : undefined;
            const confirm = removing?.revision === review.revision && removing.key === key;
            return (
              <li key={"credential:" + key} className="flex items-center gap-3 px-4 py-3">
                <KeyRound className="size-4 shrink-0 text-cf-text-muted" aria-hidden />
                <div className="min-w-0 flex-1">
                  <div className="break-all text-body font-medium text-cf-text">{key}</div>
                  <p className="mt-0.5 text-caption wrap-anywhere text-cf-text-muted">
                    {confirm ? "Remove from Keychain?" : origin ? `JSON access to ${origin}` : "Saved in Keychain"}
                  </p>
                </div>
                {confirm && <Button size="xs" variant="ghost" disabled={saving} onClick={() => { setRemoving(undefined); }}>Cancel</Button>}
                <Button size="xs" variant={confirm ? "destructive" : "outline"} disabled={stale || saving || !documentId}
                  aria-label={confirm ? `Confirm removal of ${key}` : `Remove ${key}`}
                  onClick={() => { if (confirm) void remove(key); else setRemoving({ key, revision: review.revision }); }}>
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

/** The host owns the trigger and panel. Neither lives in the HTML document. */
export function ArtifactPermissions({ access, filePath, compact = false, hidden = false }: { access: PageAccessView | null | undefined; filePath: string; compact?: boolean; hidden?: boolean }) {
  // Reuse the tab or expanded page's watch, including a symlink's spelling.
  // An atomic replacement can leave the rendered text exactly the same.
  // Keep watching when unverified so restoring the original works, too.
  useFileChanges(access?.path ? filePath : "", () => {
    if (access?.path) pageAnswered(access.path);
  }, { gone: true });
  // A CLI navigation can hide this tab without an outside click. Unmount
  // the modal (and any pending removal confirmation) with its trigger.
  const background = useShellPane()?.background;
  if (background || hidden || !access?.path) return null;
  if (access.trustState === "sandbox") {
    return <TrustPage key={JSON.stringify([access.path, access.trustRevision])} access={access} compact={compact} />;
  }
  if (!access.artifactId) return null;
  return (
    <PermissionMenu key={`${access.path}\u0000${access.artifactId}\u0000${access.documentId ?? ""}`}
      path={access.path} artifactId={access.artifactId} documentId={access.documentId}
      access={access} compact={compact} hasBridge={!access.artifactSdk && (access.consent === "owned" || access.consent === "allowed")} />
  );
}

function PermissionMenu({ path, artifactId, documentId, compact, hasBridge, access }: ArtifactIdentity & { compact: boolean; hasBridge: boolean; access: PageAccessView }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover modal open={open} onOpenChange={setOpen}>
      <Tip label="Permissions" whenTruncated>
        <PopoverTrigger asChild>
          <Button type="button" variant="ghost" size={compact ? "icon-xs" : "xs"} className={compact ? "text-cf-text-muted" : "h-5 gap-1 px-1 text-caption-sm"} data-testid="artifact-permissions">
            <Settings2 aria-hidden />
            <span className={compact ? "sr-only" : "@max-[24rem]/page-footer:sr-only"}>Permissions</span>
          </Button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent side={compact ? "bottom" : "top"} align="end" sideOffset={8} collisionPadding={12} aria-label="Artifact permissions"
        data-testid="artifact-permissions-panel" className="flex max-h-[min(32rem,var(--radix-popover-content-available-height))] w-[min(25rem,calc(100vw-24px))] flex-col p-0">
        <div className="flex shrink-0 items-start gap-3 border-b border-cf-divider px-4 py-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-body font-semibold text-cf-text">Artifact permissions</h2>
            <Tip label={tildify(path)} align="start">
              <p className="mt-0.5 truncate text-caption text-cf-text-muted"><bdi>{basename(path)}</bdi></p>
            </Tip>
          </div>
          <Button aria-label="Close permissions" variant="ghost" size="icon-xs" onClick={() => { setOpen(false); }}><X aria-hidden /></Button>
        </div>
        {(access.trustState !== "manual" || access.artifactSdk) && <PermissionsBody path={path} artifactId={artifactId} documentId={documentId} />}
        {access.trustState === "manual"
          ? <ManualTrustControls key={access.trustRevision} access={access} close={() => { setOpen(false); }} />
          : <p className="shrink-0 border-t border-cf-divider bg-cf-surface-raised px-4 py-2.5 text-caption text-cf-text-muted">
          {hasBridge
            ? "These saved choices don’t restrict access through the existing page bridge."
            : "These choices stay with this artifact until you change them."}
        </p>}
      </PopoverContent>
    </Popover>
  );
}
