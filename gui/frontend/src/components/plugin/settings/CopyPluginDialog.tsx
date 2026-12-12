import { useState } from "react";
import { FolderOpen, Loader2 } from "lucide-react";
import { pickDirectory } from "@/api/app";
import { errorMessage } from "@/api/stream";
import { useHosted } from "@/components/compose/useHostFiles";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
      <DialogContent className="max-h-[80vh] max-w-md overflow-y-auto p-5" data-testid="plugin-copy-dialog">
        <DialogTitle>Create editable copy</DialogTitle>
        <DialogDescription className="mt-1.5 break-words">
          Customize {plugin?.displayName ?? name} in your own folder. App updates leave your edits alone. The copy starts disabled with its own permissions and data.
        </DialogDescription>
        <form
          className="mt-4 space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void createCopy();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="plugin-copy-id">Plugin ID</Label>
            <Input
              id="plugin-copy-id"
              autoFocus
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
            <p id="plugin-id-hint" className="text-caption-sm text-cf-text-muted">
              {taken ? "This ID is already in use. Choose another." : "Start with a letter. Use lowercase letters, digits and single hyphens."}
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="plugin-copy-parent">Parent folder</Label>
            <div className="flex gap-2">
              <Input
                id="plugin-copy-parent"
                className="min-w-0 flex-1"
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
                <Button variant="outline" size="sm" type="button" disabled={saving} onClick={() => void chooseParent()}>
                  <FolderOpen aria-hidden /> Choose…
                </Button>
              )}
            </div>
            <p id="plugin-copy-path" className="text-caption-sm break-all text-cf-text-muted">
              {validParent && validId ? `Creates ${parent.replace(/\/+$/, "")}/code-foundry-plugin-${id}` : "Choose an existing folder inside your home directory."}
            </p>
          </div>
          {error && <p role="alert" className="text-caption break-words text-cf-error-text">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={onClose} disabled={saving}>Cancel</Button>
            <Button type="submit" size="sm" disabled={!canCreate} data-testid="plugin-copy-create">
              {saving && <Loader2 className="animate-spin" aria-hidden />}
              {saving ? "Creating…" : "Create copy"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
