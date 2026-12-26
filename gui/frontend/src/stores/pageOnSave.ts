import { create } from "zustand";

/**
 * The pages that save for themselves (cfView.onSave), by their tab. The window's Save File (cmd+S
 * outside the page, the menu, the palette) goes to the one in front when no editor of the window's
 * takes it. Only a page on screen has one, as with a tab's menu.
 */
export const usePageSaves = create<ReadonlyMap<string, () => void>>(() => new Map());

export function bindPageSave(tabId: string, save: () => void): () => void {
  usePageSaves.setState(new Map(usePageSaves.getState()).set(tabId, save), true);
  return () => {
    if (usePageSaves.getState().get(tabId) !== save) return;
    const next = new Map(usePageSaves.getState());
    next.delete(tabId);
    usePageSaves.setState(next, true);
  };
}

export function pageSaveOf(tabId: string): (() => void) | undefined {
  return usePageSaves.getState().get(tabId);
}
