import { consentLines } from "@/api/plugin";
import { PermissionDialog } from "@/components/permissions/PermissionDialog";
import { permissionRows } from "@/components/permissions/permissions";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { answerConsent, useConsentStore } from "@/stores/pluginConsent";
import { usePluginsStore } from "@/stores/plugins";

// Only shorten the standard lead. Preserve extra context such as a plugin.dev
// takeover warning and any unfamiliar confirmation verbatim.
function heading(lead: string) {
  const match = /^Enable (.+?) (\S+)\? It (runs .+ as you|opens packaged pages in a sandbox) and (may:|asks for no permissions\.)$/.exec(lead);
  if (!match) return { heading: "Enable this plugin?", description: lead };
  const [, name, version, runtime, request] = match;
  return {
    heading: <>Enable <bdi>{name}</bdi>?</>,
    description: <>Plugin v{version} · {runtime?.replace(/^./, c => c.toUpperCase())}{request === "may:" ? "" : ". No permissions requested."}</>,
  };
}

export function ConsentDialog() {
  const pending = useConsentStore((s) => s.pending);
  const regrant = usePluginsStore((s) => (pending?.plugin ? s.byName[pending.plugin]?.granted != null : false));
  if (!pending) return null;
  const { lead, items } = consentLines(pending.text);
  return (
    <Dialog open onOpenChange={open => { if (!open) answerConsent(false); }}>
      <PermissionDialog kind="plugin" {...heading(lead)} rows={permissionRows(items)} context={<>
        {regrant && <p className="mt-3 text-caption text-cf-warning-text" data-testid="consent-grew">
          This plugin is asking for more access than you previously allowed.
        </p>}
        {pending.path && <p className="mt-2 font-mono text-caption-sm"><bdi>{pending.path}</bdi></p>}
        {pending.caller && <p className="mt-2 text-caption-sm">Asked by <bdi>{pending.caller}</bdi></p>}
      </>}>
        <Button variant="outline" onClick={() => { answerConsent(false); }} data-testid="consent-cancel">Cancel</Button>
        <Button autoFocus onClick={() => { answerConsent(true); }} data-testid="consent-enable">Enable plugin</Button>
      </PermissionDialog>
    </Dialog>
  );
}
