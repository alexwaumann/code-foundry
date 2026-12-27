import type { InvokeOut } from "./gitops";

/**
 * navigated (internal/command/navigated.go): for the app's window alone, the tab of a navigation
 * that took the user's focus, and the layout's revision with it there. A page, a plugin, a thread
 * and --json get the JSON alone.
 */
export function navigated<T extends InvokeOut>(res: T, focused: boolean, tab: string | undefined, rev: number | undefined): T {
  return focused && tab && rev !== undefined && rev > 0 ? { ...res, layoutRevision: BigInt(rev), layoutTab: tab } : res;
}
