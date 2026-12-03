import { ContextMenuCheckboxItem } from "@/components/ui/context-menu";
import { CLOSES_WITH_THREAD, setClosesWithThread } from "@/shell/closesWithThread";
import { useLayoutStore } from "@/stores/layout";

/**
 * A linked tab's context menu item for its "Closes with thread" switch, checked while it is on
 * (docs/notes/tab-closes-with-thread.md): the same switch as the row under the strip.
 */
export function ClosesWithThreadItem({ tabId }: { tabId: string }) {
  const on = useLayoutStore((s) => s.tabs[tabId]?.stays !== true);
  return (
    <ContextMenuCheckboxItem
      checked={on}
      data-testid="shell-tab-menu-closes"
      onCheckedChange={(next) => {
        void setClosesWithThread(tabId, next);
      }}
    >
      {CLOSES_WITH_THREAD}
    </ContextMenuCheckboxItem>
  );
}
