/**
 * The thread the window shows next when its user closes the last thread open in the current space.
 * Closing a thread's tab (tab.close), its pane (pane.close), archiving, snoozing or
 * saving it for later, or removing it, from any of this window's paths (keys, menus, buttons, the
 * palette, bulk actions, drops): each reaches the command runner, which asks this before the command
 * runs (stores/commands.ts amendCommands) and sends `next` with it. The daemon puts that thread's tab
 * in the closed one's place in one step, so no New thread composer shows in between. Nothing is added
 * while another thread's tab is open in the space (the focus returns as it always did), for a close
 * in another space, or when lib/nextThread.ts finds no thread (the composer shows, as before). A
 * close from elsewhere (the CLI, another window, a plugin, a thread putting itself away) never
 * reaches this window's runner: it opens nothing.
 */
import type { UiContextView } from "@/api/command";
import { pickNextThread } from "@/lib/nextThread";
import { amendCommands } from "./commands";
import { useLayoutStore, type LayoutState } from "./layout";
import { putAwayOf } from "./putAwayUndo";
import { focusedTab } from "./selectionBridge";
import { getShellListOptions, getShellListThreads } from "./shellList";

/** The threads a command closes or puts away, in the order it acts on them; [] for anything else. */
export function closingOf(name: string, args: Readonly<Record<string, string>>, ctx: UiContextView, s: LayoutState): string[] {
  switch (name) {
    case "tab.close": {
      // The tab that --others keeps may be a thread's, and then has the focus after.
      if (args.others) return [];
      if (args.thread) return [args.thread === "active" ? ctx.activeThreadId : args.thread].filter(Boolean);
      const tabs = args.tab ? args.tab.split(",").map((id) => s.tabs[id]) : [focusedTab(s)];
      return tabs.flatMap((tab) => (tab?.kind === "thread" && tab.thread ? [tab.thread] : []));
    }
    case "pane.close": {
      const pane = s.panes[args.pane || (s.spaces[s.currentSpaceId]?.focus ?? "")];
      return (pane?.tabIds ?? []).flatMap((id) => {
        const tab = s.tabs[id];
        return tab?.kind === "thread" && tab.thread ? [tab.thread] : [];
      });
    }
    case "thread.archive":
    case "thread.snooze":
      return putAwayOf(name, args, ctx)?.ids ?? [];
    case "thread.remove": {
      if (args.ids) return args.ids.split(",").map((x) => x.trim()).filter((x) => x !== "");
      const id = args.id || ctx.activeThreadId;
      return id ? [id] : [];
    }
  }
  return [];
}

/** Each current-space thread tab's thread. */
function openThreads(s: LayoutState): string[] {
  return Object.values(s.tabs).flatMap((t) => (t.kind === "thread" && t.thread && s.panes[t.paneId]?.spaceId === s.currentSpaceId ? [t.thread] : []));
}

/**
 * The `next` arg for a command run by this window's user, or null: the closing threads include one
 * whose tab is open in the current space, no other thread's is, and lib/nextThread.ts finds a
 * thread. The anchor (whose sidebar row rule 3 reads) is the closing thread whose tab has the focus,
 * else the last one open in the order the command acts on them: the daemon puts the focused one away
 * last (internal/command commands_thread_next.go focusedLast), so its place is the one next takes.
 */
export function nextThreadArgs(name: string, args: Readonly<Record<string, string>>, ctx: UiContextView, s: LayoutState = useLayoutStore.getState()): Record<string, string> | null {
  if (!s.loaded || args.next) return null;
  const closing = closingOf(name, args, ctx, s);
  if (closing.length === 0) return null;
  const open = openThreads(s);
  const here = closing.filter((id) => open.includes(id));
  if (here.length === 0 || open.some((id) => !closing.includes(id))) return null;
  const front = focusedTab(s);
  const anchor = front?.kind === "thread" && front.thread && here.includes(front.thread) ? front.thread : (here.at(-1) ?? "");
  const next = pickNextThread({ threads: getShellListThreads(), opts: { ...getShellListOptions(), currentSpaceId: s.currentSpaceId }, closing, anchor });
  return next ? { next } : null;
}

/** Starts adding `next` to this window's closes; returns the stop. */
export function startNextThread(): () => void {
  return amendCommands(nextThreadArgs);
}
