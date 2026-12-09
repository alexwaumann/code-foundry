/**
 * thread.finished.next (cmd+shift+b): the unread thread whose status changed last, in any space
 * (lib/shellSections.ts isUnread, nextFinishedThread). It opens the way a sidebar row's click does
 * (openThread: its space shown, its tab focused or opened), and opening it clears it, so the next
 * press goes to the next one. Nothing when no thread is unread.
 */
import { nextFinishedThread } from "@/lib/shellSections";
import { openThread } from "./openThread";
import { getUnreadIds } from "./shellList";
import { useUiStore } from "./ui";

/** Opens the next unread thread; false, and nothing visible, when none is unread. */
export function openNextFinished(): boolean {
  const sel = useUiStore.getState().selection;
  const next = nextFinishedThread(getUnreadIds(), sel.kind === "thread" ? sel.id : null);
  if (next === null) return false;
  openThread(next);
  return true;
}
