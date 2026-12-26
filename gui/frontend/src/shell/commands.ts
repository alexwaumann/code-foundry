/**
 * How the shell runs the layout verbs (internal/command commands_tab.go,
 * commands_tab_close.go, commands_pane.go, commands_thread_open.go): every user action in the pane grid is one of them, invoked with the
 * window's context, as a key or the palette would. They answer Go's LayoutChange JSON (thread.open
 * what a navigation does); the response has the layout's `revision`, which the optimistic focus of
 * stores/layout.ts waits for.
 */
import type { KnownArgs } from "@/api/commandCall";
import type { LayoutOpView } from "@/api/layout";
import { errorMessage } from "@/api/stream";
import { notify } from "@/lib/notify";
import { runCommandForResult } from "@/stores/commands";
import { applyLayout, focusPane, focusTab, useLayoutStore } from "@/stores/layout";
import { requestPaneFocus } from "@/stores/shellView";

/** A layout verb's result: the commit's revision and what the op said. */
export interface LayoutCommandResult {
  revision: number;
  /** Whether the commit changed anything; true for a verb that does not say (thread.open). */
  changed: boolean;
  spaceId?: string;
  paneId?: string;
  tabId?: string;
  existing?: boolean;
  collapsed?: boolean;
  draftId?: string;
  nextThreadId?: string;
}

/** The result in a command's JSON; null when it has none (a refusal). */
export function layoutResultOf(json: string): LayoutCommandResult | null {
  if (!json) return null;
  try {
    const v = JSON.parse(json) as Partial<LayoutCommandResult> | null;
    return v && typeof v.revision === "number" ? (v as LayoutCommandResult) : null;
  } catch {
    return null;
  }
}

/**
 * Runs a layout verb quietly (the window shows the change; a failure is toasted). Resolves its
 * result, or null when it failed or was declined.
 */
export async function runLayoutCommand<N extends string, A extends Record<string, string>>(name: N, args?: A & KnownArgs<N, A>): Promise<LayoutCommandResult | null>;
export async function runLayoutCommand(name: string, args: Record<string, string> = {}): Promise<LayoutCommandResult | null> {
  const res = await runCommandForResult(name, args, { quiet: true });
  return res ? (layoutResultOf(res.resultJson) ?? { revision: res.layoutRevision ?? 0, changed: res.layoutRevision !== undefined, ...(res.layoutTab ? { tabId: res.layoutTab } : {}) }) : null;
}

/** Runs an op that is no command, for what only this window's user does. A failure is toasted under title. */
export async function runLayoutOp(title: string, op: LayoutOpView): Promise<void> {
  try {
    await applyLayout(op);
  } catch (err) {
    notify({ level: "error", title: `${title} failed`, description: errorMessage(err) });
  }
}

/** Focuses a pane now (optimistic) through pane.focus. */
export function focusPaneNow(paneId: string): Promise<boolean> {
  return focusPane(paneId, async () => (await runLayoutCommand("pane.focus", { pane: paneId, focus: "true" }))?.revision ?? null);
}

/** Focuses a tab now (optimistic) through tab.focus. */
export function focusTabNow(tabId: string): Promise<boolean> {
  return focusTab(tabId, async () => (await runLayoutCommand("tab.focus", { tab: tabId, focus: "true" }))?.revision ?? null);
}

/**
 * focusTabNow, then the keyboard into the tab's pane once the daemon took it. Not when the window
 * shows another tab by then (back pressed twice, quickly): a pane that takes the keyboard is
 * focused, so the first press's answer would undo the second.
 */
export async function focusTabAndKeyboard(tabId: string): Promise<boolean> {
  const ok = await focusTabNow(tabId);
  const s = useLayoutStore.getState();
  const pane = s.tabs[tabId]?.paneId;
  if (ok && pane && s.spaces[s.currentSpaceId]?.focus === pane && s.panes[pane]?.active === tabId) requestPaneFocus(pane);
  return ok;
}

/** Closes a tab (a thread's closes the thread from its space): tab.close. */
export function closeTabNow(tabId: string): Promise<LayoutCommandResult | null> {
  return runLayoutCommand("tab.close", { tab: tabId });
}

/**
 * Resolves once the layout slice holds the commit at `rev` (its event arrived), or after
 * `timeoutMs` when it does not (a dropped stream resyncs on its own).
 */
export function afterRev(rev: number, timeoutMs = 2000): Promise<void> {
  if (useLayoutStore.getState().rev >= rev) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      unsub();
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    const unsub = useLayoutStore.subscribe((s) => {
      if (s.rev >= rev) done();
    });
  });
}
