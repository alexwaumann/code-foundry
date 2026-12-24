/**
 * Switching Threads open as from the settings page: the daemon converts the layout when the
 * setting changes, closing the thread tabs and panes the new mode has no room for. settings.set
 * asks first, with the real counts, when the switch closes or moves anything (internal/command
 * threadsOpenAsQuestion), in the neutral tone: nothing is lost. Cancel writes nothing.
 */
import { runCommandForResult } from "@/stores/commands";
import { useThreadsOpenAs } from "@/shell/threadsOpenAs";

/** The setting whose change converts the layout. */
export const THREADS_OPEN_AS = "layout.threads_open_as";

/**
 * Switches Threads open as to `to` through settings.set, which asks first when the switch
 * closes or moves anything. False when the user said no or it failed (a failure toasts).
 */
export async function switchThreadsOpenAs(to: string): Promise<boolean> {
  return (await runCommandForResult("settings.set", { key: THREADS_OPEN_AS, value: to }, { quiet: true })) !== null;
}

/** Whether layout.smart_swap is on whatever it says: Threads open as Panes or Single (internal/layout ApplyWith). */
export function useSmartSwapForced(): boolean {
  return useThreadsOpenAs() !== "tabs";
}
