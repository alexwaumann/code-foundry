/**
 * The files that pages may not read, such as ~/.npmrc, which the user showed to the plugin's view
 * of one File tab (file.show, internal/store/filegrant): the daemon then lets that view read the
 * file in that tab alone. The user shows one by opening it from the window, which the daemon sees
 * for a new tab, or with Show on the tab. Each time, the view opens again. Nothing here is kept.
 */
import { create } from "zustand";
import { runCommandForResult } from "./commands";
import { waitsForShow } from "./pluginSurfaces";

interface FileShowsState {
  /** How often the file of each layout tab was shown. */
  shown: Readonly<Record<string, number>>;
}

export const useFileShowsStore = create<FileShowsState>()(() => ({ shown: {} }));

/** How often the file of the layout tab called tabId was shown: its view opens again each time. */
export function useFileShows(tabId: string): number {
  return useFileShowsStore((s) => s.shown[tabId] ?? 0);
}

/**
 * Shows the file at path (absolute, as the tab showed it to the user) to the view of the layout
 * tab called tabId. A refusal says why in a toast, unless `quiet`. Whether it was shown.
 */
export async function showFile(tabId: string, path: string, quiet = false): Promise<boolean> {
  const res = await runCommandForResult("file.show", { tab: tabId, path }, { quiet: true, ...(quiet && { expected: () => true }) });
  if (!res) return false;
  useFileShowsStore.setState((s) => ({ shown: { ...s.shown, [tabId]: (s.shown[tabId] ?? 0) + 1 } }));
  return true;
}

/**
 * The user opened the file of a File tab that is open already: it is shown to the tab's view, as a
 * new tab's file is, if the view waits for that.
 */
export function showFileAgain(tabId: string, path: string): void {
  if (waitsForShow(tabId)) void showFile(tabId, path, true);
}
