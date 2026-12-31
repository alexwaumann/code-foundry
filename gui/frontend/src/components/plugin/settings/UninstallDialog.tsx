import { useId, useState } from "react";
import {
  Dialog,
  DialogBody,
  DialogButton,
  DialogButtons,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogNotice,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { uninstallPlugin } from "@/stores/pluginRegistry";
import { usePlugin } from "@/stores/plugins";
import { useThreadsStore } from "@/stores/threads";

/**
 * Asks before uninstalling a plugin, with the choice to delete what it keeps too (plugin
 * uninstall --purge: its data folder, its secrets in the Keychain, its logs and the
 * consent given). The command is then run without asking again. The plugin's own threads
 * are removed either way, and the dialog says how many.
 */
export function UninstallDialog({ name, onClose }: { name: string; onClose: () => void }) {
  const p = usePlugin(name);
  const [purge, setPurge] = useState(false);
  const purgeId = useId();
  const displayName = p?.displayName ?? name;
  const bundled = p?.install?.kind === "bundled";
  const again = bundled
    ? "It stays removed across app updates. You can restore it from Browse all."
    : p?.dev
      ? "Your folder stays: you can link it again later."
      : "You can install it again later.";
  const threads = useThreadsStore((s) => ownedBy(s.owned, s.byId, name));
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent width={448} data-testid="uninstall-dialog">
        <DialogHeader>
          <DialogTitle className="break-words">Uninstall {displayName}?</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <DialogDescription>{again}</DialogDescription>
          {/* The switch at the right, centred on its two lines. */}
          <div className="flex items-center gap-4">
            <label htmlFor={purgeId} className="min-w-0 flex-1">
              <span className="block text-body-sm">Also delete its data</span>
              <span className="block text-caption">
                {bundled ? "Its data and logs." : "Its data, secrets and logs."} This cannot be undone.
              </span>
            </label>
            <Switch id={purgeId} checked={purge} onCheckedChange={setPurge} data-testid="uninstall-purge" />
          </div>
        </DialogBody>
        {threads > 0 && <DialogNotice data-testid="uninstall-threads">It removes its {threads === 1 ? "1 thread" : `${String(threads)} threads`}.</DialogNotice>}
        <DialogButtons>
          <DialogButton onClick={onClose} data-testid="uninstall-cancel">Cancel</DialogButton>
          <DialogButton
            main
            destructive
            onClick={() => {
              onClose();
              void uninstallPlugin(name, purge);
            }}
            data-testid="uninstall-confirm"
          >
            Uninstall
          </DialogButton>
        </DialogButtons>
      </DialogContent>
    </Dialog>
  );
}

/** How many of the owned threads belong to plugin name (archived ones too). */
function ownedBy(owned: readonly string[] | undefined, byId: Readonly<Record<string, { owner?: string }>>, name: string): number {
  const owner = `plugin:${name}`;
  return owned?.filter((id) => byId[id]?.owner === owner).length ?? 0;
}
