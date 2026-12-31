import { useState } from "react";
import { Plus, X } from "lucide-react";
import { readWords } from "@/components/settings/catalog/model";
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
import { useNow } from "@/lib/clock";
import { listSetting, settingList } from "@/lib/settingList";
import { usePluginRegistryStore } from "@/stores/pluginRegistry";
import { saveSettings, useSettingValue } from "@/stores/settings";
import { REGISTRIES_SETTING, registryCount, registryErrorWords, registryUrl, shortSource } from "./registry";

/** One registry of the setting: its source, how it was last read, a failure in words, and its remove button. */
function RegistryRow({ item, busy, onRemove }: { item: string; busy: boolean; onRemove: () => void }) {
  const url = registryUrl(item);
  const r = usePluginRegistryStore((s) => s.browse?.registries.find((x) => x.url === url));
  const now = useNow(60_000);
  const name = shortSource(url);
  return (
    <li className="flex min-w-0 items-center gap-2 rounded-lg border border-cf-border py-2 pr-2 pl-3" data-testid="registry-status" data-error={r?.error ? "true" : undefined}>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 truncate text-body-sm text-cf-text" data-testid="registry-name">{name}</span>
          {r && r.fetchedAtMs !== null && (
            <span className="ml-auto shrink-0 text-caption tabular-nums" data-testid="registry-read">{readWords(r.fetchedAtMs, now)}</span>
          )}
        </div>
        {r && <p className="text-caption" data-testid="registry-count">{registryCount(r)}</p>}
        {r?.error && (
          <p className="text-caption break-words text-cf-warning-text" role="alert">
            {registryErrorWords(r.error)}
            {r.cached ? " Showing what it listed last time." : ""}
          </p>
        )}
        {r?.issues.map((issue) => (
          <p key={issue} className="text-caption break-words text-cf-warning-text">
            {issue}
          </p>
        ))}
      </div>
      <Tip label="Remove">
        <Button variant="ghost" size="icon-xs" className="shrink-0 text-cf-text-muted" aria-label={`Remove ${name}`} disabled={busy} onClick={onRemove} data-testid="registry-remove">
          <X aria-hidden />
        </Button>
      </Tip>
    </li>
  );
}

/**
 * Settings → Plugins' Registries, from the page's ⋯ menu and the "no registry" line: the
 * plugins.registries setting as a list in its order, each registry as last read, with a field
 * to add one. Each change is saved at once; the daemon refuses one it cannot read, in words.
 */
export function RegistriesDialog({ onClose }: { onClose: () => void }) {
  const items = settingList(useSettingValue(REGISTRIES_SETTING));
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function save(next: string[]): Promise<boolean> {
    setSaving(true);
    const result = await saveSettings({ [REGISTRIES_SETTING]: listSetting(next) });
    setSaving(false);
    setError(result.ok ? "" : (result.issues[REGISTRIES_SETTING] ?? result.error));
    return result.ok;
  }

  async function add() {
    const typed = draft.trim();
    if (!typed) return;
    if (items.some((item) => registryUrl(item) === registryUrl(typed))) {
      setDraft("");
      return;
    }
    if (await save([...items, typed])) setDraft("");
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent width={560} className="max-h-[80vh] overflow-y-auto" data-testid="plugin-registries">
        <DialogHeader>
          <DialogTitle>Plugin registries</DialogTitle>
          <DialogSubtitle>
            <DialogDescription>Where “Browse all” looks, in this order</DialogDescription>
          </DialogSubtitle>
        </DialogHeader>
        <DialogBody>
          {items.length > 0 ? (
            <ul className="grid gap-2" data-testid="plugin-registries-list">
              {items.map((item) => (
                <RegistryRow key={item} item={item} busy={saving} onRemove={() => void save(items.filter((x) => x !== item))} />
              ))}
            </ul>
          ) : (
            <p className="text-caption" data-testid="plugin-registries-none">None yet: Browse all lists the built-in plugins alone.</p>
          )}
          {/* data-setting: where a link to the setting puts the caret (focusSetting). */}
          <div className="relative" data-setting={REGISTRIES_SETTING}>
            <Plus aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-cf-text-muted" />
            <Input
              className="pl-8"
              aria-label="Add a registry"
              placeholder="owner/repository or an address"
              autoCapitalize="none"
              spellCheck={false}
              value={draft}
              disabled={saving}
              aria-invalid={error ? true : undefined}
              onChange={(e) => {
                setDraft(e.target.value);
                setError("");
              }}
              onKeyDown={(e) => {
                // The field's own Enter adds what it holds; the dialog has no main button for it to press.
                if (e.key === "Enter" && !e.metaKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void add();
                }
              }}
              data-testid="registry-add"
            />
          </div>
        </DialogBody>
        {error && <DialogNotice tone="error" data-testid="registry-add-error">{error}</DialogNotice>}
        <div className="mt-5 flex items-center gap-3">
          <p className="text-caption">Saved as you change it</p>
          <DialogButtons className="mt-0 ml-auto">
            <DialogButton onClick={onClose} data-testid="plugin-registries-close">Close</DialogButton>
          </DialogButtons>
        </div>
      </DialogContent>
    </Dialog>
  );
}
