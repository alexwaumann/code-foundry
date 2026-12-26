/** The native menu (gui/menu.go) reflects this window. Only the page owns shortcuts. */
import { appInfo, onRunCommandMenu, setMenuState } from "@/api/app";
import { topModal } from "@/lib/modalFocus";
import { notify } from "@/lib/notify";
import { isSnoozed } from "@/lib/snooze";
import { callOf } from "@/api/command";
import { useCommandsStore } from "@/stores/commands";
import { contextKey, getUiContext } from "@/stores/context";
import { canSaveFile, useFileEditStore } from "@/stores/fileEdit";
import { canFindIn } from "@/stores/fileFinder";
import { useLayoutStore } from "@/stores/layout";
import { usePageSaves } from "@/stores/pageOnSave";
import { focusedTab } from "@/stores/selectionBridge";
import { zoomUi } from "@/stores/settings";
import { shellDrawn, useShellViewStore } from "@/stores/shellView";
import { useSubagentViewStore } from "@/stores/subagentView";
import { useThreadsStore } from "@/stores/threads";
import { useUiStore, ZOOM_DEFAULT, ZOOM_MAX, ZOOM_MIN } from "@/stores/ui";
import { openHelp } from "@/stores/views";
import { modalAllowsCommand, pageModal, startableFromWindow, startCommand, togglePalette, toggleSidebar } from "./bindings";

/** Resolve both the grayed-out state and the actual click from one snapshot. */
function menuContext() {
  const ui = useUiStore.getState();
  const modal = topModal();
  const palette = modal?.matches('[data-region="palette"]') ?? ui.palette.open;
  const layout = useLayoutStore.getState();
  const tab = focusedTab(layout);
  const ctx = getUiContext();
  const thread = useThreadsStore.getState().byId[ctx.activeThreadId];
  const list = useCommandsStore.getState();
  const current = list.contextKey === contextKey(ctx);
  // name: a call ("thread.new", "tab.move --edge right"), or a view action of gui/menu.go.
  function action(name: string): (() => void) | null {
    // Zoom changes the whole window. Nothing behind a dialog should run.
    if (name === "view.zoom.in") return ui.zoom < ZOOM_MAX ? () => { zoomUi(1); } : null;
    if (name === "view.zoom.out") return ui.zoom > ZOOM_MIN ? () => { zoomUi(-1); } : null;
    if (name === "view.zoom.reset") return ui.zoom !== ZOOM_DEFAULT ? () => { zoomUi(null); } : null;
    if (name === "palette.open") return !modal || palette || pageModal(modal) ? togglePalette : null;
    if (palette) return null;
    const help = name === "help.guide" || name === "help.shortcuts";
    if (modal && !modalAllowsCommand(help ? "help.open" : name, modal)) return null;
    if (help) return () => { openHelp(name === "help.guide" ? "guide" : "shortcuts"); };
    if (name === "view.sidebar") return toggleSidebar;

    const command = list.commands.find((c) => callOf(c) === name);
    if (!command || !startableFromWindow(command)) return null;
    // The daemon's list trails a change of focus. Never reuse a previous
    // thread's availability or ask for an id when its tab has gone away.
    if (name === "thread.rename" || name === "thread.fork" || name === "thread.archive" || name === "thread.snooze") {
      if (!current || !thread || tab?.thread !== thread.id) return null;
    }
    if (name === "file.goto" && (!current || !canFindIn(ctx.activeThreadId))) return null;
    if (name === "file.write" && !canSaveFile()) return null;
    if ((name === "terminal.quick" || name === "terminal.cycle") && !tab?.thread) return null;
    if ((name === "tab.close" || name === "pane.close" || name === "pane.fullscreen") && !tab) return null;
    if ((name.startsWith("terminal.") || name.startsWith("tab.") || name.startsWith("pane.")) && !shellDrawn()) return null;
    return () => { startCommand(command); };
  }
  return { action, thread, covered: modal !== null || palette };
}

export function runMenuCommand(name: string): void {
  const context = menuContext();
  const run = context.action(name);
  if (run) run();
  else if (!context.covered) {
    const title = useCommandsStore.getState().commands.find((c) => callOf(c) === name)?.title ?? name;
    notify({ level: "info", title: `${title} is not available here` });
  }
}

/** Coalesce store and focus changes after React commits. Serialize writes so a
 * slow host cannot restore an earlier state. Only send changed menu states. */
function syncMenu(names: string[]): () => void {
  let last = "";
  let frame = 0;
  let sending = false;
  let dirty = false;
  let stopped = false;
  function schedule() {
    dirty = true;
    if (!frame && !sending && !stopped) frame = requestAnimationFrame(update);
  }
  function update() {
    frame = 0;
    dirty = false;
    const { action, thread } = menuContext();
    const enabled = names.filter((name) => action(name) !== null);
    const archived = thread?.archivedAtMs != null;
    const snoozed = !!thread && isSnoozed(thread);
    const key = JSON.stringify([enabled, archived, snoozed]);
    if (key === last) return;
    sending = true;
    void setMenuState(enabled, archived, snoozed).then(() => {
      last = key;
    }).catch((err: unknown) => {
      console.warn("native menu", err);
    }).finally(() => {
      sending = false;
      if (dirty) schedule();
    });
  }
  const off = [
    useCommandsStore.subscribe(schedule),
    useUiStore.subscribe(schedule),
    useLayoutStore.subscribe(schedule),
    useFileEditStore.subscribe(schedule),
    usePageSaves.subscribe(schedule),
    useThreadsStore.subscribe(schedule),
    useSubagentViewStore.subscribe(schedule),
    useShellViewStore.subscribe(schedule),
  ];
  // Radix portals are body children. Observe their open/close edges, never
  // mutations in a streaming timeline or editor.
  const states = new MutationObserver(schedule);
  function portals() {
    states.disconnect();
    for (const dialog of document.body.querySelectorAll(':scope > [data-slot="dialog-content"]')) {
      states.observe(dialog, { attributes: true, attributeFilter: ["data-state"] });
    }
    schedule();
  }
  const body = new MutationObserver(portals);
  body.observe(document.body, { childList: true });
  document.addEventListener("focusin", schedule);
  portals();
  return () => {
    stopped = true;
    cancelAnimationFrame(frame);
    document.removeEventListener("focusin", schedule);
    states.disconnect();
    body.disconnect();
    for (const unsub of off) unsub();
  };
}

export function startMenuCommands(): () => void {
  const off = onRunCommandMenu(runMenuCommand);
  let stop: (() => void) | undefined;
  let disposed = false;
  void appInfo().then((info) => {
    if (!disposed && info?.menuCommands.length) stop = syncMenu(info.menuCommands);
  });
  return () => {
    disposed = true;
    off();
    stop?.();
  };
}
