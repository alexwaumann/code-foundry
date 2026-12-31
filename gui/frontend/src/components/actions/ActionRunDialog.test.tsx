import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { dismissNotice } from "@/lib/notify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionRunFinishedView, ActionRunOutputView } from "@/api/actions";
import { dropToasterTimers } from "@/test/toaster";

vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
const runs = vi.hoisted(() => new Map<string, ActionRunOutputView>());
vi.mock("@/api/actions", async (orig) => ({ ...(await orig<typeof import("@/api/actions")>()), getActionRun: (runId: string) => Promise.resolve(runs.get(runId) ?? null) }));

const { ActionRunDialog } = await import("./ActionRunDialog");
const { exitLine } = await import("@/lib/actions");
const { Toaster } = await import("@/components/ui/sonner");
const { daemon, invocationsOf, resetDaemon } = await import("@/test/daemonFakes");
const { layoutOf, pane, row: split, seedLayout, space, tab } = await import("@/test/shellLayout");
const { ACTION_IDS, actionRun, fakeActionCommands, seedActions } = await import("@/test/actionsWorld");
const { CF, GP, seedWorld } = await import("@/test/projectsWorld");
const { dispatchEvent } = await import("@/stores/events");
const { useActionDialogStore } = await import("@/stores/actionDialog");
const { useActionsStore } = await import("@/stores/actions");
const { resetLayout } = await import("@/stores/layout");
const { useShellViewStore } = await import("@/stores/shellView");
const { useUiStore } = await import("@/stores/ui");

/**
 * A failed worktree-create run: its toast from the action source's run_finished (stores/events.ts),
 * Open selecting the thread and showing the run's captured output (ActionRunDialog), and Run in
 * terminal running it again (the keyboard into its tab). e2e/actions.spec.ts keeps the dialog's lines
 * and buttons in a 360px window.
 */

const toasts = () => [...document.querySelectorAll<HTMLElement>("[data-sonner-toast]")];
const toastOf = (text: string) => toasts().find((t) => t.textContent.includes(text));

function finished(o: Partial<ActionRunFinishedView>): ActionRunFinishedView {
  return { runId: "r-setup", actionId: ACTION_IDS.install, actionName: "Install deps", projectId: "repo-cf", threadId: "s-1", exitCode: 1, mode: "background", trigger: "worktree-create", terminalId: "", ...o };
}

function runFinished(f: ActionRunFinishedView) {
  act(() => {
    dispatchEvent({ source: "action", event: { kind: "runFinished", finished: f } });
  });
}

async function settle(n = 3) {
  for (let i = 0; i < n; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

dropToasterTimers(); // before the file's hooks: the Toaster mounts on fake timers

beforeEach(() => {
  resetDaemon();
  resetLayout();
  runs.clear();
  seedWorld();
  seedActions();
  useActionDialogStore.setState({ editor: null, runId: null, seq: 0 });
  const install = useActionsStore.getState().byId[ACTION_IDS.install];
  if (!install) throw new Error("no Install deps");
  const owner = { threadId: "s-1", projectId: "repo-cf", worktree: CF };
  runs.set("r-setup", {
    run: actionRun("r-setup", install, owner, "", { mode: "background", trigger: "worktree-create", running: false, exitCode: 1, startedAtMs: 1_000, finishedAtMs: 2_200 }),
    output: "npm ERR! missing script: install\n",
    truncated: false,
  });
  act(() => {
    useUiStore.getState().select({ kind: "thread", id: "s-2" });
  });
  render(
    <>
      <ActionRunDialog />
      <Toaster />
    </>,
  );
});

afterEach(() => {
  act(() => {
    dismissNotice();
  });
  cleanup();
});

describe("exitLine", () => {
  it.each([
    [1, 1_000, 1_600, "Exited with code 1 after 0.6s"],
    [2, 0, 4_000, "Exited with code 2 after 4.0s"],
    [127, null, null, "Exited with code 127"],
  ])("code %i from %s to %s: %s", (code, start, end, line) => {
    expect(exitLine(code, start, end)).toBe(line);
  });
});

describe("a failed worktree-create run", () => {
  it("toasts; Open selects its thread and shows the run's output; Run in terminal runs it again for the thread, the keyboard in its tab", async () => {
    fakeActionCommands((threadId) => (threadId === "s-2" ? { projectId: "repo-gp", worktree: GP } : { projectId: "repo-cf", worktree: CF }));
    // The daemon opens the run's tab beside the thread's as it starts the run.
    const run = daemon.handlers.get("action.run");
    daemon.handlers.set("action.run", async (inv) => {
      const res = await (run as NonNullable<typeof run>)(inv);
      const { terminalId } = JSON.parse(res.resultJson) as { terminalId: string };
      await seedLayout(layoutOf([space(split("r-1", [pane("p-1", [tab("t-th", "thread", "s-1")]), pane("p-2", [tab("t-run", "terminal", "s-1", { params: { terminal: terminalId } })])]), "p-1")]));
      return res;
    });
    const seq = useShellViewStore.getState().focusRequest.seq;
    runFinished(finished({}));
    await waitFor(() => {
      expect(toastOf("Install deps exited with code 1.")).toBeDefined();
    });
    fireEvent.click(within(toastOf("Install deps exited with code 1.") as HTMLElement).getByRole("button", { name: "Open" }));
    await settle();
    expect(useUiStore.getState().selection).toEqual({ kind: "thread", id: "s-1" });
    const out = screen.getByTestId("action-run-dialog");
    expect(within(out).getByRole("heading").textContent).toBe("“Install deps” failed");
    expect(within(out).getByTestId("action-run-place").textContent).toBe("code-foundry @ main");
    // How it ended, in the error colour, above the command; no dot, no icon.
    const meta = within(out).getByTestId("action-run-meta");
    expect(meta.textContent).toBe("Exited with code 1 after 1.2s");
    expect(meta.className).toContain("text-cf-error-text");
    expect(within(out).getByTestId("action-run-output").textContent).toBe("$ pnpm install\nnpm ERR! missing script: install\n");
    expect(within(out).queryByRole("button", { name: "Close" })).not.toBeNull();
    expect(out.querySelector("[data-slot=dialog-x]")).toBeNull();

    fireEvent.click(within(out).getByTestId("action-run-again"));
    await settle();
    expect(screen.queryByTestId("action-run-dialog")).toBeNull();
    expect(invocationsOf("action.run").map((i) => [i.args, i.context.activeThreadId])).toEqual([[{ action: ACTION_IDS.install, mode: "terminal" }, "s-1"]]);
    expect(useShellViewStore.getState().focusRequest).toEqual({ paneId: "p-2", seq: seq + 1 });
  });

  it("a passing setup run stays quiet; a failure's toast stays until its × closes it", async () => {
    runFinished(finished({ runId: "r-ok", exitCode: 0 }));
    runFinished(finished({ runId: "r-build", actionId: ACTION_IDS.build, actionName: "Build", exitCode: 2 }));
    await waitFor(() => {
      expect(toastOf("Build exited with code 2.")).toBeDefined();
    });
    expect(toasts().filter((t) => t.textContent.includes("code 0"))).toHaveLength(0);
    expect(toasts()).toHaveLength(1);
    fireEvent.click(within(toastOf("Build exited with code 2.") as HTMLElement).getByRole("button", { name: "Close toast" }));
    await waitFor(() => {
      expect(toastOf("Build exited with code 2.")).toBeUndefined();
    });
  });

  it("a user's failed run (its tab shows it) does not toast", async () => {
    runFinished(finished({ runId: "r-user", actionId: ACTION_IDS.test, actionName: "Test", trigger: "user", mode: "terminal", terminalId: "t-run" }));
    runFinished(finished({ runId: "r-build", actionId: ACTION_IDS.build, actionName: "Build", exitCode: 2 }));
    await waitFor(() => {
      expect(toastOf("Build exited with code 2.")).toBeDefined();
    });
    expect(toasts()).toHaveLength(1);
  });
});
