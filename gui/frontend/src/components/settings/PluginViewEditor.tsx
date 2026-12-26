import { useShallow } from "zustand/react/shallow";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { usePluginsStore } from "@/stores/plugins";
import { builtInSurface, canProvide, providersForView, readyProvider, viewForSetting } from "@/stores/pluginViews";
import type { EditorProps } from "./editor";
import { filesNote } from "./filesNote";

const ORIGINAL = "original";

export function PluginViewEditor({ field, value, pending, invalid, commit }: EditorProps) {
  const view = viewForSetting(field.key);
  const providers = usePluginsStore(useShallow((state) => providersForView(state, view)));
  // "" is the view's built-in where it has one, which is then not offered a second time by name.
  const builtIn = usePluginsStore((state) => (view ? builtInSurface(state, view)?.kind : undefined));
  const own = builtIn ? "Built-in" : "Code Foundry";
  const panels = providers.flatMap((plugin) => plugin.surfaces
    .filter((s) => view && canProvide(view, s) && s.builtInFor !== view)
    .map((surface) => ({ surface, plugin })));
  const chosen = value === builtIn ? "" : value;
  const choice = panels.find(({ surface }) => surface.kind === chosen);
  const unavailable = chosen && !readyProvider(choice?.plugin);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Select value={chosen || ORIGINAL} onValueChange={(kind) => {
        if (!pending) commit(kind === ORIGINAL ? "" : kind);
      }}>
        <SelectTrigger className="w-full" aria-label={field.title} aria-invalid={invalid || undefined} data-value={value} data-testid={view && `plugin-view-${view}`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent align="end">
          <SelectItem value={ORIGINAL}>{own}</SelectItem>
          {chosen && !choice && <SelectItem value={chosen} disabled>{chosen} (unavailable)</SelectItem>}
          {panels.map(({ surface: s, plugin }) => {
            const active = readyProvider(plugin);
            const label = (s.title === plugin.displayName ? s.title : `${plugin.displayName} · ${s.title}`) + filesNote(s.files);
            return (
              <SelectItem key={s.kind} value={s.kind} disabled={!active} data-testid={`plugin-view-option-${s.kind}`}>
                {label}{!active && (plugin.enabled ? " (unavailable)" : " (disabled)")}
              </SelectItem>
            );
          })}
        </SelectContent>
      </Select>
      {unavailable && <p className="text-caption-sm text-cf-text-muted" role="status">Using {builtIn ? "the built-in" : "Code Foundry"} until this view is available.</p>}
      {choice?.surface.files && <p className="text-caption-sm text-cf-text-muted">Other files: {own}</p>}
    </div>
  );
}
