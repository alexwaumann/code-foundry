import { useSyncExternalStore } from "react";
let state = { renaming: "", adding: "" };
const listeners = new Set();
function set(next) {
    state = { ...state, ...next };
    for (const l of listeners)
        l();
}
const subscribe = (l) => {
    listeners.add(l);
    return () => listeners.delete(l);
};
export const projectKey = (id) => `p:${id}`;
export const workspaceKey = (id) => `ws:${id}`;
/** `key` is projectKey or workspaceKey. */
export const startRename = (key) => set({ renaming: key });
export const endRename = (key) => {
    if (state.renaming === key)
        set({ renaming: "" });
};
export const useRenaming = (key) => useSyncExternalStore(subscribe, () => state.renaming === key);
export const openAdding = (workspace) => set({ adding: workspace });
export const closeAdding = () => set({ adding: "" });
export const useAdding = (workspace) => useSyncExternalStore(subscribe, () => state.adding === workspace);
