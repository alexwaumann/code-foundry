import { useShallow } from "zustand/react/shallow";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { usePluginsStore } from "@/stores/plugins";
import { canProvide, providersForView, readyProvider, viewForSetting } from "@/stores/pluginViews";
import type { EditorProps } from "./editor";

const ORIGINAL = "original";

export function PluginViewEditor({ field, value, pending, invalid, commit }: EditorProps) {
  const view = viewForSetting(field.key);
  const providers = usePluginsStore(useShallow((state) => providersForView(state, view)));
  const panels = providers.flatMap((plugin) => plugin.surfaces
    .filter((s) => view && canProvide(view, s))
    .map((surface) => ({ surface, plugin })));
  const choice = panels.find(({ surface }) => surface.kind === value);
  const unavailable = value && !readyProvider(choice?.plugin);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Select value={value || ORIGINAL} disabled={pending} onValueChange={(kind) => {
        commit(kind === ORIGINAL ? "" : kind);
      }}>
        <SelectTrigger className="w-full" aria-label={field.title} aria-invalid={invalid || undefined} data-value={value} data-testid={view && `plugin-view-${view}`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent align="end">
          <SelectItem value={ORIGINAL}>Code Foundry</SelectItem>
          {value && !choice && <SelectItem value={value} disabled>{value} (unavailable)</SelectItem>}
          {panels.map(({ surface: s, plugin }) => {
            const active = readyProvider(plugin);
            const label = s.title === plugin.displayName ? s.title : `${plugin.displayName} · ${s.title}`;
            return (
              <SelectItem key={s.kind} value={s.kind} disabled={!active} data-testid={`plugin-view-option-${s.kind}`}>
                {label}{!active && (plugin.enabled ? " (unavailable)" : " (disabled)")}
              </SelectItem>
            );
          })}
        </SelectContent>
      </Select>
      {unavailable && <p className="text-caption-sm text-cf-text-muted" role="status">Using Code Foundry until this view is available.</p>}
    </div>
  );
}
