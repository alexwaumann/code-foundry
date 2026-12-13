import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, KeyRound } from "lucide-react";
import { decideSecretShare, listSecretShares, type SecretShareView } from "@/api/plugin";
import { Button } from "@/components/ui/button";
import { usePluginsStore } from "@/stores/plugins";

function PluginName({ name }: { name: string }) {
  const label = usePluginsStore(s => s.byName[name]?.displayName);
  return label && label !== name
    ? <><bdi>{label}</bdi> <span className="font-mono text-caption-sm font-normal text-cf-text-muted">({name})</span></>
    : <bdi>{name}</bdi>;
}

function ShareRow({ row, busy, enabled, decide }: {
  row: SecretShareView;
  busy: boolean;
  enabled: boolean;
  decide: (row: SecretShareView, allow: boolean) => void;
}) {
  const { owner, key, recipient, access, decision } = row;
  const read = access === "read";
  const allowed = decision === "allowed";
  const [review, setReview] = useState(false);
  const pending = decision === "pending";
  const action = read ? "Allow reading" : "Allow replacement";
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3">
      <div className="min-w-0 flex-1 basis-60">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="break-all text-body-sm font-medium text-cf-text"><PluginName name={recipient} /></span>
          {!pending && <span className="rounded-sm border border-cf-border px-1.5 text-caption-sm text-cf-text-muted">{allowed ? "Allowed" : "Denied"}</span>}
        </div>
        <p className="mt-0.5 break-words text-caption text-cf-text-muted">
          {read ? "Read" : "Replace"} <code className="break-all text-cf-text">{key}</code> from <span className="break-all text-cf-text"><PluginName name={owner} /></span>
        </p>
        {(pending || review || allowed) && (
          <p className="mt-1 text-caption-sm text-cf-text-muted">
            {read ? "Reading reveals the value to the backend. Revoking access won’t erase copies." : "Replacement overwrites the value. Reading it needs separate approval."}
          </p>
        )}
        {!enabled && (pending || review) && <p className="mt-1 text-caption-sm text-cf-text-muted">Start both plugins to allow access.</p>}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {allowed ? (
          <Button variant="outline" size="xs" disabled={busy} onClick={() => { decide(row, false); }}>Revoke</Button>
        ) : pending || review ? (
          <>
            {pending
              ? <Button variant="outline" size="xs" disabled={busy} onClick={() => { decide(row, false); }}>Deny</Button>
              : <Button variant="ghost" size="xs" disabled={busy} onClick={() => { setReview(false); }}>Cancel</Button>}
            <Button size="xs" disabled={busy || !enabled} onClick={() => { decide(row, true); }}>{action}</Button>
          </>
        ) : <Button variant="outline" size="xs" disabled={busy} onClick={() => { setReview(true); }}>Review</Button>}
      </div>
    </li>
  );
}

/** Requests never interrupt the user with repeated dialogs. Every answer
 * applies to the exact row shown, even across concurrent Settings windows. */
export function CredentialSharing() {
  const plugins = usePluginsStore(s => s.byName);
  const [rows, setRows] = useState<SecretShareView[]>([]);
  const [reload, setReload] = useState(0);
  const [loaded, setLoaded] = useState<{ plugins: typeof plugins; reload: number }>();
  const loading = loaded?.plugins !== plugins || loaded.reload !== reload;
  const [offline, setOffline] = useState(false);
  const [failure, setFailure] = useState(false);
  const [saving, setSaving] = useState(false);
  const writing = useRef(false);
  const [expanded, setExpanded] = useState<boolean>();
  useEffect(() => {
    const controller = new AbortController();
    void listSecretShares(controller.signal).then(
      result => {
        if (controller.signal.aborted) return;
        setRows(result);
        setOffline(false);
        setLoaded({ plugins, reload });
      },
      () => {
        if (controller.signal.aborted) return;
        setOffline(true);
        setLoaded({ plugins, reload });
      },
    );
    return () => { controller.abort(); };
  }, [plugins, reload]);

  function decide(row: SecretShareView, allow: boolean) {
    if (writing.current || loading || offline) return;
    writing.current = true;
    setSaving(true);
    setFailure(false);
    setExpanded(true);
    void decideSecretShare(row.id, allow).catch(() => { setFailure(true); }).finally(() => {
      writing.current = false;
      setSaving(false);
      setReload(v => v + 1);
    });
  }

  if (offline) return (
    <div role="alert" className="flex items-center justify-between gap-2 text-caption text-cf-error-text">
      Couldn’t load credential sharing.
      <Button size="xs" variant="outline" disabled={loading} onClick={() => { setReload(v => v + 1); }}>Retry</Button>
    </div>
  );
  if (!rows.length && !failure) return null;
  const pending = rows.filter(r => r.decision === "pending");
  const resolved = rows.filter(r => r.decision !== "pending");
  const open = expanded ?? pending.length > 0;
  const Icon = open ? ChevronDown : ChevronRight;
  const ready = (name: string) => plugins[name]?.state === "running" && plugins[name].enabled;
  return (
    <section aria-label="Credential sharing" className="overflow-hidden rounded-lg border border-cf-border bg-cf-surface-raised">
      <button type="button" aria-expanded={open} onClick={() => { setExpanded(!open); }}
        className="flex w-full items-center gap-2 px-4 py-3 text-left text-body-sm font-medium text-cf-text hover:bg-cf-control-hover">
        <KeyRound className="size-4 text-cf-text-muted" aria-hidden />
        Credential sharing
        <span className="ml-auto text-caption font-normal text-cf-text-muted">
          {pending.length ? `${String(pending.length)} pending` : `${String(rows.filter(r => r.decision === "allowed").length)} allowed`}
        </span>
        <Icon className="size-4 text-cf-text-muted" aria-hidden />
      </button>
      {open && (
        <>
          {failure && <p className="px-4 pb-2 text-caption text-cf-error-text" role="alert">Access couldn’t be confirmed. Check the latest decisions and try again.</p>}
          <ul aria-busy={loading || saving} className="max-h-80 divide-y divide-cf-divider overflow-y-auto border-t border-cf-divider">
            {[...pending, ...resolved].map(row => (
              <ShareRow key={row.id} row={row} busy={loading || saving} enabled={ready(row.owner) && ready(row.recipient)} decide={decide} />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
