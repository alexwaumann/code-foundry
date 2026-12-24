import { Code, ConnectError } from "@connectrpc/connect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandView } from "@/api/command";
import type { UpdateStatusView } from "@/api/update";

const invokeCommand = vi.hoisted(() => vi.fn(() => Promise.resolve({ message: "ok", resultJson: "" })));
const listCommands = vi.hoisted(() => vi.fn(() => Promise.resolve([])));
vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), invokeCommand, listCommands }));

// Whether unsaved File-tab edits let a restart go (fileEditGuards.ts guardRestart): true at once
// when nothing is dirty; a promise after the question.
const guardRestart = vi.hoisted(() => vi.fn<() => true | Promise<boolean>>(() => true));
vi.mock("./fileEditGuards", () => ({ guardRestart }));

const getUpdateStatus = vi.hoisted(() => vi.fn());
vi.mock("@/api/update", async (orig) => ({ ...(await orig<typeof import("@/api/update")>()), getUpdateStatus }));

const { useCommandsStore } = await import("./commands");
const { useHealthStore } = await import("./health");
const { applyUpdateEvent, runUpdateAction, startUpdateSync, useUpdateStore } = await import("./update");
const { presentCommand } = await import("@/keys/bindings");
const { onBeforeRestart } = await import("./beforeRestart");

function cmd(name: string): CommandView {
  return { name } as CommandView;
}

function calls(): [string, boolean | undefined][] {
  return (invokeCommand.mock.calls as unknown as [string, unknown, unknown, unknown, { confirmed?: boolean } | undefined][]).map((c) => [c[0], c[4]?.confirmed]);
}

beforeEach(() => {
  useUpdateStore.setState({ status: null, dialogOpen: true, pending: null, restarting: null, error: null });
});

afterEach(() => {
  vi.clearAllMocks();
  useCommandsStore.setState({ commands: [] });
});

describe("runUpdateAction('restart')", () => {
  it("invokes app.restart confirmed (no confirm dialog) and switches to Restarting", async () => {
    useCommandsStore.setState({ commands: [cmd("app.restart"), cmd("daemon.restart")] });
    await expect(runUpdateAction("restart")).resolves.toBe(true);
    expect(calls()).toEqual([["app.restart", true]]);
    expect(useUpdateStore.getState()).toMatchObject({ restarting: { install: "" }, dialogOpen: true, pending: null, error: null });
  });

  it("waits for what must be saved first (the drafts' attachments being staged)", async () => {
    useCommandsStore.setState({ commands: [cmd("app.restart")] });
    let save: () => void = () => undefined;
    const off = onBeforeRestart(() => new Promise<void>((r) => (save = r)));
    try {
      const done = runUpdateAction("restart");
      await Promise.resolve();
      expect(calls()).toEqual([]);
      save();
      await expect(done).resolves.toBe(true);
      expect(calls()).toEqual([["app.restart", true]]);
    } finally {
      off();
    }
  });

  it("from downloaded, remembers the version app.restart installs (the status moves on before it returns)", async () => {
    useCommandsStore.setState({ commands: [cmd("app.restart")] });
    useUpdateStore.setState({ status: { state: "downloaded", targetVersion: "v0.2.0" } as UpdateStatusView });
    invokeCommand.mockImplementationOnce(() => {
      useUpdateStore.setState({ status: { state: "installed", targetVersion: "v0.2.0" } as UpdateStatusView });
      return Promise.resolve({ message: "installed v0.2.0; restarting Code Foundry", resultJson: "" });
    });
    await expect(runUpdateAction("restart")).resolves.toBe(true);
    expect(calls()).toEqual([["app.restart", true]]);
    expect(useUpdateStore.getState().restarting).toEqual({ install: "v0.2.0" });
  });

  it("from installed it only restarts", async () => {
    useCommandsStore.setState({ commands: [cmd("app.restart")] });
    useUpdateStore.setState({ status: { state: "installed", targetVersion: "v0.2.0" } as UpdateStatusView });
    await expect(runUpdateAction("restart")).resolves.toBe(true);
    expect(useUpdateStore.getState().restarting).toEqual({ install: "" });
  });

  it("other failures land in the dialog and do not restart", async () => {
    useCommandsStore.setState({ commands: [cmd("app.restart")] });
    invokeCommand.mockRejectedValueOnce(new ConnectError("install v0.2.0: installer: exit status 1", Code.FailedPrecondition));
    await expect(runUpdateAction("restart")).resolves.toBe(false);
    expect(calls()).toEqual([["app.restart", true]]);
    expect(useUpdateStore.getState()).toMatchObject({ restarting: null, error: "install v0.2.0: installer: exit status 1" });
  });
});

describe("runUpdateAction with unsaved File-tab edits", () => {
  it.each(["restart", "relaunch"] as const)("%s: Keep editing runs nothing and closes the dialog, so the file is in front", async (action) => {
    useCommandsStore.setState({ commands: [cmd("app.restart"), cmd("app.relaunch")] });
    guardRestart.mockReturnValueOnce(Promise.resolve(false));
    await expect(runUpdateAction(action)).resolves.toBe(false);
    expect(guardRestart).toHaveBeenCalledTimes(1);
    expect(calls()).toEqual([]);
    expect(useUpdateStore.getState()).toMatchObject({ dialogOpen: false, pending: null, restarting: null, error: null });
  });

  it("restart: once saved or discarded it restarts", async () => {
    useCommandsStore.setState({ commands: [cmd("app.restart")] });
    guardRestart.mockReturnValueOnce(Promise.resolve(true));
    await expect(runUpdateAction("restart")).resolves.toBe(true);
    expect(calls()).toEqual([["app.restart", true]]);
    expect(useUpdateStore.getState().restarting).toEqual({ install: "" });
  });

  it("nothing dirty: the restart starts in the same tick", async () => {
    useCommandsStore.setState({ commands: [cmd("app.restart")] });
    const done = runUpdateAction("restart");
    expect(useUpdateStore.getState().pending).toBe("restart");
    await expect(done).resolves.toBe(true);
  });

  it("check and download ask nothing", async () => {
    await runUpdateAction("download");
    expect(guardRestart).not.toHaveBeenCalled();
  });
});

describe("runUpdateAction('download')", () => {
  it("invokes app.update (UpdateService.Download in the daemon)", async () => {
    await expect(runUpdateAction("download")).resolves.toBe(true);
    expect(calls().map((c) => c[0])).toEqual(["app.update"]);
    expect(useUpdateStore.getState()).toMatchObject({ pending: null, error: null, restarting: null });
  });
});

// The palette's two update entries (e2e update.spec.ts used to run them through cmd+k).
describe("the update commands' presenters", () => {
  beforeEach(() => {
    useUpdateStore.setState({ dialogOpen: false });
  });

  it("app.update.check opens the dialog and checks", async () => {
    expect(presentCommand("app.update.check")).toBe(true);
    expect(useUpdateStore.getState().dialogOpen).toBe(true);
    await vi.waitFor(() => {
      expect(useUpdateStore.getState().pending).toBeNull();
    });
    expect(calls().map((c) => c[0])).toEqual(["app.update.check"]);
  });

  it("app.update opens the dialog and downloads", async () => {
    expect(presentCommand("app.update")).toBe(true);
    expect(useUpdateStore.getState().dialogOpen).toBe(true);
    await vi.waitFor(() => {
      expect(useUpdateStore.getState().pending).toBeNull();
    });
    expect(calls().map((c) => c[0])).toEqual(["app.update"]);
  });
});

describe("applyUpdateEvent", () => {
  const st = (state: UpdateStatusView["state"], targetVersion: string) => ({ state, targetVersion }) as UpdateStatusView;

  // The daemon titles app.update ("Download v0.2.0") and app.restart ("Install v0.2.0 and
  // Restart") from the state (internal/command/commands_update_test.go); the palette re-lists.
  it("re-lists the commands when the state or the target changes, not on a repeat", () => {
    useUpdateStore.setState({ status: st("idle", "") });
    applyUpdateEvent({ kind: "status", status: st("available", "v0.2.0") });
    expect(useUpdateStore.getState().status?.state).toBe("available");
    expect(listCommands).toHaveBeenCalledTimes(1);
    applyUpdateEvent({ kind: "status", status: st("available", "v0.2.0") });
    expect(listCommands).toHaveBeenCalledTimes(1);
    applyUpdateEvent({ kind: "status", status: st("available", "v0.3.0") });
    expect(listCommands).toHaveBeenCalledTimes(2);
    applyUpdateEvent({ kind: "status", status: st("downloaded", "v0.3.0") });
    expect(listCommands).toHaveBeenCalledTimes(3);
  });
});

describe("a daemon that is too old for the window", () => {
  const seen = (version: string) => {
    useHealthStore.setState({ status: "ok", health: { pid: 1, version, uptimeSeconds: 1 }, error: null });
  };
  const old = { state: "available", currentVersion: "v0.28.0" } as UpdateStatusView;
  let stop: () => void;

  beforeEach(() => {
    useUpdateStore.setState({ status: null, dialogOpen: false, oldDaemon: false });
    useHealthStore.setState({ status: "connecting", health: null, error: null });
    getUpdateStatus.mockResolvedValue(old);
    stop = startUpdateSync();
  });
  afterEach(() => {
    stop();
  });

  it("asks for the status by a call, since no event will bring it, and opens the dialog", async () => {
    seen("v0.28.0");
    await vi.waitFor(() => {
      expect(useUpdateStore.getState().dialogOpen).toBe(true);
    });
    expect(useUpdateStore.getState()).toMatchObject({ oldDaemon: true, status: old });
  });

  it("opens the dialog once, so Later stays closed through the next pings", async () => {
    seen("v0.28.0");
    await vi.waitFor(() => {
      expect(useUpdateStore.getState().dialogOpen).toBe(true);
    });
    useUpdateStore.setState({ dialogOpen: false });
    seen("v0.28.0");
    await Promise.resolve();
    expect(useUpdateStore.getState().dialogOpen).toBe(false);
    expect(getUpdateStatus).toHaveBeenCalledTimes(1);
  });

  it("asks again on the next ping after a failed call", async () => {
    getUpdateStatus.mockRejectedValueOnce(new Error("no"));
    seen("v0.28.0");
    await vi.waitFor(() => {
      expect(getUpdateStatus).toHaveBeenCalledTimes(1);
    });
    await Promise.resolve();
    await Promise.resolve();
    seen("v0.28.0");
    await vi.waitFor(() => {
      expect(useUpdateStore.getState().dialogOpen).toBe(true);
    });
  });

  it.each(["v0.29.0", "v0.30.0-tip.3", "dev", "mock"])("leaves %s alone", async (version) => {
    seen(version);
    await Promise.resolve();
    expect(useUpdateStore.getState()).toMatchObject({ oldDaemon: false, dialogOpen: false });
    expect(getUpdateStatus).not.toHaveBeenCalled();
  });

  it("clears, and closes its dialog, once a restart brings one that is not", async () => {
    seen("v0.28.0");
    await vi.waitFor(() => {
      expect(useUpdateStore.getState().dialogOpen).toBe(true);
    });
    seen("v0.30.0");
    expect(useUpdateStore.getState()).toMatchObject({ oldDaemon: false, dialogOpen: false });
  });
});
