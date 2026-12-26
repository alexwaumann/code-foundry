import { useSyncExternalStore } from "react";

/**
 * What the pages hold while the document lives: the name being edited (a project's or a
 * workspace's, in its row or its page's header), and the workspace whose Add project list is open.
 * A menu starts them; the page that draws them ends them.
 */
interface State {
  renaming: string;
  adding: string;
}

let state: State = { renaming: "", adding: "" };
const listeners = new Set<() => void>();

function set(next: Partial<State>) {
  state = { ...state, ...next };
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export const projectKey = (id: string) => `p:${id}`;
export const workspaceKey = (id: string) => `ws:${id}`;

/** `key` is projectKey or workspaceKey. */
export const startRename = (key: string) => set({ renaming: key });
export const endRename = (key: string) => {
  if (state.renaming === key) set({ renaming: "" });
};
export const useRenaming = (key: string) => useSyncExternalStore(subscribe, () => state.renaming === key);

export const openAdding = (workspace: string) => set({ adding: workspace });
export const closeAdding = () => set({ adding: "" });
export const useAdding = (workspace: string) => useSyncExternalStore(subscribe, () => state.adding === workspace);
