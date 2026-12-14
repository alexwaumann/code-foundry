import { ContextMenuItem, ContextMenuLabel, ContextMenuSeparator } from "@/components/ui/context-menu";
import { useMenus } from "./tabMenu";

export function PluginTabItems({ tabId }: { tabId: string }) {
  const entry = useMenus(s => s.get(tabId));
  if (!entry) return null;
  const { contribution, fallback } = entry;
  return <>
    {contribution && <>
      <ContextMenuLabel className="max-w-64 truncate">{contribution.owner}</ContextMenuLabel>
      {contribution.items.map(item => <ContextMenuItem key={item.id} disabled={item.disabled} onSelect={() => {
        if (!item.disabled && useMenus.getState().get(tabId)?.contribution === contribution) contribution.select(item.id);
      }}><bdi className="max-w-64 truncate">{item.label}</bdi></ContextMenuItem>)}
      <ContextMenuSeparator />
    </>}
    {fallback && <>
      <ContextMenuItem onSelect={() => {
        if (useMenus.getState().get(tabId)?.fallback === fallback) fallback.run();
      }}><span className="max-w-64 truncate">{fallback.title}</span></ContextMenuItem>
      <ContextMenuSeparator />
    </>}
  </>;
}
