import { useState } from "react";
import { FolderOpen } from "lucide-react";
import { pickDirectory } from "@/api/app";
import { errorMessage } from "@/api/stream";
import { useHosted } from "@/components/compose/useHostFiles";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogButton,
  DialogButtons,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogNotice,
  DialogSubtitle,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tip } from "@/components/ui/tooltip";
import { copyBundledPlugin } from "@/stores/pluginRegistry";
import { usePlugin } from "@/stores/plugins";

function initialName(name: string): string {
  return `my-${name}`.slice(0, 64).replace(/-$/, "");
}

/** Copying writes files and links them. Enabling is a separate choice on the new row. */
export function CopyPluginDialog({ name, onClose, onCreated }: { name: string; onClose: () => void; onCreated: (id: string) => void }) {
  const plugin = usePlugin(name);
  const [id, setId] = useState(() => initialName(name));
  const [parent, setParent] = useState("~");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const host = useHosted();
  const taken = usePlugin(id);
  const validId = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(id) && id.length <= 64;
  const validParent = parent === "~" || parent.startsWith("~/") || parent.startsWith("/");
  const canCreate = validId && !taken && validParent && !saving && plugin?.install?.kind === "bundled";

  async function chooseParent() {
    try {
      const selected = await pickDirectory(parent);
      if (selected) {
        setError("");
        setParent(selected);
      }
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function createCopy() {
    if (!canCreate) return;
    setError("");
    setSaving(true);
    try {
      const failure = await copyBundledPlugin(name, id, parent);
      if (failure) setError(failure);
      else onCreated(id);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent width={448} className="max-h-[80vh] overflow-y-auto" data-testid="plugin-copy-dialog">
        <DialogHeader>
          <DialogTitle>Make an editable copy</DialogTitle>
          <DialogSubtitle>
            <span className="text-cf-text">{plugin?.displayName ?? name}</span>
            <DialogDescription>App updates leave the copy alone.</DialogDescription>
          </DialogSubtitle>
        </DialogHeader>
        <DialogBody>
          <div className="grid gap-1.5">
            <label htmlFor="plugin-copy-id" className="text-label">Name</label>
            <Input
              id="plugin-copy-id"
              className="font-mono"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={64}
              value={id}
              disabled={saving}
              aria-invalid={!validId || !!taken}
              aria-describedby="plugin-id-hint"
              onChange={(event) => {
                setId(event.target.value);
                setError("");
              }}
            />
            <p id="plugin-id-hint" className={taken ? "text-caption text-cf-error-text" : "text-caption"}>
              {taken ? "A plugin has this name: pick another." : "Lower-case letters, digits and hyphens"}
            </p>
          </div>
          <div className="grid gap-1.5">
            <label htmlFor="plugin-copy-parent" className="text-label">Folder</label>
            <div className="relative">
              <Input
                id="plugin-copy-parent"
                className={host ? "pr-9 font-mono" : "font-mono"}
                autoCapitalize="none"
                spellCheck={false}
                value={parent}
                disabled={saving}
                aria-invalid={!validParent}
                aria-describedby="plugin-copy-path"
                onChange={(event) => {
                  setParent(event.target.value);
                  setError("");
                }}
              />
              {host && (
                <Tip label="Choose a folder">
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    className="absolute top-1/2 right-1.5 -translate-y-1/2 text-cf-text-muted"
                    aria-label="Choose a folder"
                    disabled={saving}
                    onClick={() => void chooseParent()}
                    data-testid="plugin-copy-choose"
                  >
                    <FolderOpen aria-hidden />
                  </Button>
                </Tip>
              )}
            </div>
            <p id="plugin-copy-path" className="text-caption [overflow-wrap:anywhere]">
              {validParent && validId
                ? `The copy goes in ${parent.replace(/\/+$/, "")}/code-foundry-plugin-${id} and starts turned off.`
                : "Pick a folder in your home folder."}
            </p>
          </div>
        </DialogBody>
        {error && <DialogNotice tone="error">{error}</DialogNotice>}
        <DialogButtons>
          <DialogButton onClick={onClose} disabled={saving}>Cancel</DialogButton>
          <DialogButton main disabled={!canCreate} onClick={() => void createCopy()} data-testid="plugin-copy-create">
            {saving ? "Making copy…" : "Make copy"}
          </DialogButton>
        </DialogButtons>
      </DialogContent>
    </Dialog>
  );
}
