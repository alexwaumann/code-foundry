import { ContextMenuItem, ContextMenuShortcut } from "@/components/ui/context-menu";
import { formatChord } from "@/keys/chord";
import { closeFromMenu, closeOthersFromMenu } from "@/shell/tabMenuClose";
import { useLayoutStore, type TabEntry } from "@/stores/layout";

/**
 * The end of every tab's context menu (docs/notes/tab-close-others.md): Close, for a surface
 * whose own items have none (a thread's and a terminal's do), and Close others, which keeps this
 * tab and closes the rest of its pane, disabled when it is alone there. Both act on the tab the
 * menu is for, not the active one. The chord is the one the thread's Close shows.
 */
export function TabCloseItem({ tab }: { tab: TabEntry }) {
  return (
    <ContextMenuItem
      data-testid="shell-tab-menu-close"
      onSelect={() => {
        void closeFromMenu(tab.id);
      }}
    >
      Close
      <ContextMenuShortcut>{formatChord("cmd+w")}</ContextMenuShortcut>
    </ContextMenuItem>
  );
}

export function TabCloseOthersItem({ tab }: { tab: TabEntry }) {
  const alone = useLayoutStore((s) => (s.panes[tab.paneId]?.tabIds.length ?? 0) <= 1);
  return (
    <ContextMenuItem
      data-testid="shell-tab-menu-close-others"
      disabled={alone}
      onSelect={() => {
        void closeOthersFromMenu(tab.id);
      }}
    >
      Close others
    </ContextMenuItem>
  );
}
