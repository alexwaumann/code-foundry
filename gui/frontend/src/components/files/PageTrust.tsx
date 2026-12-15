import { useRef, useState } from "react";
import { ShieldCheck } from "lucide-react";
import type { PageAccessView } from "@/api/page";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tip } from "@/components/ui/tooltip";
import { tildify } from "@/lib/path";
import { changePageTrust } from "@/stores/pageAnswers";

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

export function TrustPage({ access, compact }: { access: PageAccessView; compact: boolean }) {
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
        <p className="text-body-sm">This file will run directly in WebKit. Only trust it if you trust its source and the scripts it loads.</p>
        <p className="text-body-sm text-cf-text-muted">It stays trusted after any change to the file, until you stop trusting it.{access.trustHistory !== "restore" && " Access to Code Foundry data requires separate approval."}</p>
        {access.trustHistory === "restore" && <p className="text-body-sm text-cf-warning-text">Trusting this page again will restore its saved permissions and credentials.</p>}
        {error}
        <div className="flex justify-end gap-2">
          <Button size="xs" variant="outline" disabled={saving} onClick={() => { setOpen(false); }}>Cancel</Button>
          <Button size="xs" disabled={saving} onClick={() => { void save("trust"); }}>Trust page</Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** The foot of a trusted page's panel: the user can stop trusting any page, also one a thread created (`note`). */
export function TrustControls({ access, note, close }: { access: PageAccessView; note?: string | undefined; close: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const { saving, save, error } = useTrustDecision(access, close);
  const manual = access.trustState === "manual";
  const allowed = access.consent === "allowed";
  return (
    <div className="flex shrink-0 flex-col gap-2 border-t border-cf-divider px-4 py-3">
      {!confirm && manual && !access.artifactSdk && (
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-body-sm font-medium">Code Foundry bridge</p>
            <p className="text-caption text-cf-text-muted">Read threads and projects, run commands on click and fetch network resources.</p>
          </div>
          <Button size="xs" variant="outline" disabled={saving} onClick={() => { void save(allowed ? "deny-bridge" : "allow-bridge"); }}>
            {allowed ? "Stop allowing" : "Allow"}
          </Button>
        </div>
      )}
      {confirm && <p className="text-body-sm">Return to the sandbox and stop access in all open views? Changes to the file won’t bring the trust back. Trusting the page again restores its saved permissions and credentials.</p>}
      {error}
      <div className="flex items-center justify-end gap-2">
        {confirm
          ? <Button size="xs" variant="ghost" disabled={saving} onClick={() => { setConfirm(false); }}>Cancel</Button>
          : <p className="min-w-0 flex-1 text-caption text-cf-text-muted">{manual ? "Trusted by you" : note}</p>}
        <Button size="xs" variant={confirm ? "destructive" : "outline"} disabled={saving}
          onClick={() => { if (confirm) void save("untrust"); else setConfirm(true); }}>{confirm ? "Return to sandbox" : "Stop trusting"}</Button>
      </div>
    </div>
  );
}
