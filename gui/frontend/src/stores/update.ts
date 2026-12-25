import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { notify } from "@/lib/notify";
import { appInfo, onCheckForUpdatesMenu } from "@/api/app";
import { invokeCommand } from "@/api/command";
import { errorMessage } from "@/api/stream";
import type { UpdateEventView, UpdateStatusView } from "@/api/update";
import { daemonTooOld, type Restarting } from "@/lib/update";
import { beforeRestart } from "./beforeRestart";
import { invokeConfirmed, refreshCommands } from "./commands";
import { getUiContext } from "./context";
import { confirmRestartOverHeld, guardRestart } from "./fileEditGuards";
import { useHealthStore } from "./health";
import { restartCutsOff } from "@/lib/thread";
import { useThreadsStore } from "./threads";

export type UpdateAction = "check" | "download" | "relaunch" | "restart";

interface UpdateSlice {
  /** The daemon's updater status (from the events stream); null until the first event. */
  status: UpdateStatusView | null;
  /** The window shell's own version; null outside Wails. */
  guiVersion: string | null;
  /** The daemon is too old for this window (lib/update.ts daemonTooOld). */
  oldDaemon: boolean;
  dialogOpen: boolean;
  /** An action the dialog started and is waiting on. */
  pending: UpdateAction | null;
  /**
   * Restart now succeeded: the dialog shows "Restarting…" ("Installing and restarting…"
   * when it installed a download) until the window goes away. null before.
   */
  restarting: Restarting | null;
  error: string | null;
}

export const useUpdateStore = create<UpdateSlice>()(() => ({
  status: null,
  guiVersion: null,
  oldDaemon: false,
  dialogOpen: false,
  pending: null,
  restarting: null,
  error: null,
}));

/** Events-stream reducer for the update source. */
export function applyUpdateEvent(ev: UpdateEventView): void {
  if (ev.kind === "relaunch") {
    // Inside the app the Wails host follows relaunch requests itself (gui/relaunch.go).
    void appInfo().then((app) => {
      if (!app) notify({ level: "info", title: "Relaunch requested", description: "Reopen the app to run the installed version." });
    });
    return;
  }
  const prev = useUpdateStore.getState().status;
  useUpdateStore.setState({ status: ev.status });
  // app.update's availability and title ("Download vX") and app.restart's ("Install vX
  // and Restart") follow the state.
  if (prev?.state !== ev.status.state || prev.targetVersion !== ev.status.targetVersion) void refreshCommands();
}

/**
 * Ids of the threads a restart cuts off (working, waiting on the user or running background work; restartCutsOff:
 * the daemon's own count), in sidebar order.
 */
export function useCutOffThreadIds(): string[] {
  return useThreadsStore(
    useShallow((s) => {
      const ids: string[] = [];
      for (const id of s.order) {
        const x = s.byId[id];
        if (x && restartCutsOff(x) !== null) ids.push(id);
      }
      return ids;
    }),
  );
}

export function openUpdateDialog(opts: { check?: boolean } = {}): void {
  useUpdateStore.setState({ dialogOpen: true, error: null });
  if (opts.check) void runUpdateAction("check");
}

export function closeUpdateDialog(): void {
  useUpdateStore.setState({ dialogOpen: false, pending: null, restarting: null, error: null });
}

/** Check and download are both app.update, which checks and then downloads what it found; relaunch is the window's restart alone. */
const actionCommands: Record<Exclude<UpdateAction, "restart">, { name: string; args: Record<string, string> }> = {
  check: { name: "app.update", args: {} },
  download: { name: "app.update", args: {} },
  relaunch: { name: "app.restart", args: { window: "true" } },
};

/**
 * Restart now: app.restart installs a downloaded update, closes the threads, asks the
 * window host to relaunch once the daemon has exited, and exits. The dialog is the confirmation, so it goes in with
 * confirmed set (no second confirm dialog).
 */
async function restartApp(): Promise<void> {
  // What must be saved first is (the drafts, after the attachments being staged).
  await beforeRestart();
  await invokeCommand("app.restart", getUiContext(), {}, undefined, { confirmed: true });
}

/**
 * Runs an update action through the registry (like every user action). The dialog
 * renders progress from the status events; errors land in the dialog, not a toast.
 * Restart switches the dialog to "Restarting…" and keeps it open: the window goes away.
 * A restart or relaunch first asks about unsaved File-tab edits (guardRestart, as the palette's
 * app.restart does); Keep editing closes the dialog so the file is in front, and nothing runs. A
 * restart then names the unsaved text the daemon holds that no tab asked about, which the daemon's
 * own question would have (confirmRestartOverHeld).
 */
export async function runUpdateAction(action: UpdateAction): Promise<boolean> {
  if (action === "restart" || action === "relaunch") {
    const asked = guardRestart(action === "relaunch" ? { window: "true" } : {});
    if (asked !== true && !(await asked)) {
      closeUpdateDialog();
      return false;
    }
    const over = action === "restart" ? confirmRestartOverHeld() : true;
    if (over !== true && !(await over)) {
      closeUpdateDialog();
      return false;
    }
  }
  useUpdateStore.setState({ pending: action, error: null });
  try {
    if (action === "restart") {
      // Read before the call: the daemon has moved on (installed) by the time it returns.
      const st = useUpdateStore.getState().status;
      const install = st?.state === "downloaded" ? st.targetVersion : "";
      await restartApp();
      useUpdateStore.setState({ restarting: { install }, dialogOpen: true });
      return true;
    }
    const { name, args } = actionCommands[action];
    const res = await invokeConfirmed(name, args, getUiContext());
    if (!res) return false;
    if (action === "relaunch" && res.message.startsWith("no app window")) notify({ level: "info", title: "Relaunch requested", description: res.message });
    return true;
  } catch (err) {
    useUpdateStore.setState({ error: errorMessage(err) });
    return false;
  } finally {
    useUpdateStore.setState((s) => (s.pending === action ? { pending: null } : {}));
    void refreshCommands();
  }
}

/**
 * Opens the dialog on a daemon that is too old for this window: a daemon from before the
 * WebSocket tunnel (v0.21.6) sends the window no events, so a window updated by `install.sh`
 * would sit on it with no chip and no dialog. The dialog says that the two cannot work together
 * from the versions alone, the daemon's from its ping: such a daemon has no read of its status
 * that this window knows. Its Restart now is app.restart, a plain call, and the host follows it
 * over the Unix socket. Restarting by itself would cut off working threads, so it asks.
 */
function watchForOldDaemon(): () => void {
  let seen = "";
  return useHealthStore.subscribe((s) => {
    const version = s.health?.version ?? "";
    if (version === seen) return;
    seen = version;
    const oldDaemon = daemonTooOld(version);
    // A restart from a terminal has settled it: the dialog that asked for one has nothing to say.
    if (useUpdateStore.getState().oldDaemon && !oldDaemon) closeUpdateDialog();
    useUpdateStore.setState({ oldDaemon });
    if (!oldDaemon) return;
    useUpdateStore.setState({ status: oldDaemonStatus(version), dialogOpen: true });
  });
}

/** What the dialog knows of a daemon that is too old: its version. */
function oldDaemonStatus(version: string): UpdateStatusView {
  return {
    state: "idle", currentVersion: version, enabled: true, disabledReason: "", releaseRepo: "", channel: "stable", checking: false,
    lastCheckedAt: null, lastCheckError: "", latestVersion: "", targetVersion: "", notesUrl: "", progress: "", failureReason: "",
  };
}

/** Loads the GUI's own version, wires the app menu's "Check for Updates…" and watches for a daemon that is too old for it. */
export function startUpdateSync(): () => void {
  const unwatch = watchForOldDaemon();
  appInfo()
    .then((info) => {
      useUpdateStore.setState({ guiVersion: info?.version ?? null });
    })
    .catch(() => undefined);
  const unmenu = onCheckForUpdatesMenu(() => {
    openUpdateDialog({ check: true });
  });
  return () => {
    unwatch();
    unmenu();
  };
}
