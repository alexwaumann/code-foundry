/**
 * What the shell's sidebar is built from (lib/shellSections.ts): the classic list's keys
 * (stores/context.ts) with each thread's space, the current space's drafts, and the options.
 * Also the sidebar's thread order for the keys (cmd+1..9, thread.next/previous).
 * See docs/notes/shell-16-sidebar.md.
 */
import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  isUnread,
  needsBySpace,
  needsList,
  needsScopeOf,
  shellThreadOrder,
  unreadBySpace,
  type ShellDraft,
  type ShellListOptions,
  type ShellListThread,
} from "@/lib/shellSections";
import { decodeThreadListKeys, getListOptions, getListThreads, useThreadListKeys } from "./context";
import { spaceOfThread, useLayoutStore } from "./layout";
import { useSettingsStore, useSettingValue } from "./settings";
import { useShellSidebarStore } from "./shellSidebar";
import { useThreadsStore } from "./threads";
import { useUiStore } from "./ui";

/** The setting the Needs you section's scope is stored in. */
export const NEEDS_SCOPE_KEY = "sidebar.needs_scope";

/** Each thread's space, in the threads store's order (a primitive per thread, so moves rebuild and nothing else does). */
export function useThreadSpaces(): string[] {
  const order = useThreadsStore((s) => s.order);
  return useLayoutStore(useShallow((s) => order.map((id) => spaceOfThread(s, id))));
}

const NO_DRAFTS: readonly ShellDraft[] = [];

/** The current space's drafts, newest first: id and label only (a param change does not rebuild the list). */
export function useCurrentDrafts(): readonly ShellDraft[] {
  const keys = useLayoutStore(useShallow((s) => (s.spaces[s.currentSpaceId]?.drafts ?? NO_DRAFTS).map((d) => `${d.id}\u0001${d.label}`)));
  return keys.length === 0
    ? NO_DRAFTS
    : keys.map((k) => {
        const [id = "", label = ""] = k.split("\u0001");
        return { id, label };
      });
}

export function useNeedsScope(): "all" | "space" {
  return needsScopeOf(useSettingValue(NEEDS_SCOPE_KEY));
}

/** The shell list's threads read imperatively. */
export function getShellListThreads(): ShellListThread[] {
  const layout = useLayoutStore.getState();
  return getListThreads().map((t) => ({ ...t, spaceId: spaceOfThread(layout, t.id) }));
}

/** The shell list's options read imperatively, as the sidebar renders them. */
export function getShellListOptions(): ShellListOptions {
  const layout = useLayoutStore.getState();
  const prefs = useShellSidebarStore.getState();
  return {
    ...getListOptions(),
    currentSpaceId: layout.currentSpaceId,
    needsScope: needsScopeOf(useSettingsStore.getState().snapshot?.values[NEEDS_SCOPE_KEY]),
    needsCollapsed: prefs.needsCollapsed,
    activeCollapsed: prefs.activeCollapsed,
  };
}

/**
 * Thread ids in the sidebar's order as drawn: the expanded list's, or the rail's icons while the
 * sidebar is collapsed to it (lib/shellSections.ts shellThreadOrder).
 */
export function sidebarThreadOrder(): string[] {
  return shellThreadOrder(getShellListThreads(), getShellListOptions(), !useUiStore.getState().sidebarExpanded);
}

/** The Needs you list's ids read imperatively (cmd+shift+a). */
export function getNeedsIds(): string[] {
  return needsList(getShellListThreads(), getShellListOptions()).ids;
}

/**
 * The count a space tab can show: the threads in that space that Needs you lists for it
 * (lib/shellSections.ts needsBySpace), by space id. Which tabs show it is SpaceTabs'. Rebuilt when a thread's list key or space
 * changes, as the sidebar is.
 */
export function useNeedsBySpace(): Readonly<Record<string, number>> {
  const keys = useThreadListKeys();
  const spaces = useThreadSpaces();
  return useMemo(() => needsBySpace(decodeThreadListKeys(keys).map((t, i) => ({ ...t, spaceId: spaces[i] ?? "" }))), [keys, spaces]);
}

/**
 * The unread threads of every space (lib/shellSections.ts isUnread) by space id: what marks a
 * space tab as unread. Rebuilt as useNeedsBySpace is.
 */
export function useUnreadBySpace(): Readonly<Record<string, number>> {
  const keys = useThreadListKeys();
  const spaces = useThreadSpaces();
  return useMemo(() => unreadBySpace(decodeThreadListKeys(keys).map((t, i) => ({ ...t, spaceId: spaces[i] ?? "" }))), [keys, spaces]);
}

/**
 * The unread threads' ids in every space, read imperatively (thread.finished.next), most recent
 * status change first. The time is the thread's own, not the list key's (which drops it for a
 * pinned thread); a thread without one comes last.
 */
export function getUnreadIds(): string[] {
  const byId = useThreadsStore.getState().byId;
  const at = (id: string) => byId[id]?.statusChangedAtMs ?? null;
  const ids = getShellListThreads()
    .filter(isUnread)
    .map((t) => t.id);
  return [...ids.filter((id) => at(id) !== null).sort((a, b) => (at(b) ?? 0) - (at(a) ?? 0)), ...ids.filter((id) => at(id) === null)];
}
