import { useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { RowSwitch } from "@/components/settings/catalog/CatalogRow";
import type { SectionFields } from "@/components/settings/model";
import { SectionCard } from "@/components/settings/SectionCard";
import { SettingRow } from "@/components/settings/SettingRow";
import { pausedPlugins, useBackgroundCounts } from "@/shell/pageCache";
import { usePluginsStore } from "@/stores/plugins";
import { saveSettings, useSettingValue } from "@/stores/settings";

function PluginActivity({ name, enabled, limited, busy, change }: {
  name: string; enabled: boolean; limited: boolean; busy: boolean; change: (enabled: boolean) => void;
}) {
  const title = usePluginsStore(s => s.byName[name]?.displayName || name);
  const { active, waiting } = useBackgroundCounts(name);
  const counts = [];
  if (active) counts.push(`${String(active)} active`);
  if (waiting) counts.push(`${String(waiting)} waiting for a slot`);
  const status = !enabled ? "Paused" : limited ? "Paused by tab limit" : counts.join(" · ") || "No hidden tabs active";
  return (
    <div className="flex items-center gap-3 border-t border-cf-divider px-3 py-2">
      <div className="min-w-0 flex-1">
        <p className="truncate text-label">{title}</p>
        <p className="text-caption" role="status">{status}</p>
      </div>
      <RowSwitch checked={enabled} disabled={busy} busy={busy} label={`Keep ${title} active while open`} testId="plugin-background-switch" onChange={change} />
    </div>
  );
}

export function BackgroundTabs({ section }: { section: SectionFields }) {
  const owners = usePluginsStore(useShallow(s => s.order.filter(name => {
    const p = s.byName[name];
    return p?.enabled && !p.needsConsent && p.permissions.capabilities.includes("background.active") && p.granted?.capabilities.includes("background.active");
  })));
  const limit = section.fields.find(f => f.key === "plugins.background_tabs");
  const paused = useSettingValue("plugins.paused_background");
  const limited = useSettingValue("plugins.background_tabs") === "0";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!owners.length || !limit || paused === undefined) return null;
  const excluded = pausedPlugins(paused);
  function change(name: string, enabled: boolean) {
    const next = new Set(excluded);
    if (enabled) next.delete(name);
    else next.add(name);
    setBusy(true);
    void saveSettings({ "plugins.paused_background": [...next].sort().join(",") }).then(result => {
      setBusy(false);
      setError(result.ok ? "" : result.error);
    });
  }
  return (
    <SectionCard id={section.section.id} heading={section.section.title} description={section.section.description}>
      <SettingRow field={limit} />
      {owners.map(name => <PluginActivity key={name} name={name} enabled={!excluded.has(name)} limited={limited}
        busy={busy} change={enabled => { change(name, enabled); }} />)}
      {error && <p role="alert" className="px-3 py-2 text-caption text-cf-error-text">{error}</p>}
    </SectionCard>
  );
}
