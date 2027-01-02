import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { dismissNotice } from "@/lib/notify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionIconName } from "@/api/actions";
import { dropToasterTimers } from "@/test/toaster";

vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
vi.mock("@/api/gh", async (orig) => ({ ...(await orig<typeof import("@/api/gh")>()), ...(await import("@/test/daemonFakes")).ghFakes }));
vi.mock("@/api/worktreeDetail", async (orig) => ({ ...(await orig<typeof import("@/api/worktreeDetail")>()), ...(await import("@/test/daemonFakes")).detailFakes }));
// This window's events stream, which a caller's ask names.
vi.mock("@/api/events", async (orig) => ({ ...(await orig<typeof import("@/api/events")>()), currentClientId: () => "w1" }));

const { AppDialogOutlet } = await import("@/components/dialog/AppDialogOutlet");
const { presentAskedActionEditor } = await import("./openActionDialog");
const { Toaster } = await import("@/components/ui/sonner");
const { daemon, invocationsOf, refuse, resetDaemon } = await import("@/test/daemonFakes");
const { ACTION_IDS, action, seedActions } = await import("@/test/actionsWorld");
const { seedWorld } = await import("@/test/projectsWorld");
const { useActionsStore } = await import("@/stores/actions");
const { closeAsked } = await import("@/stores/askedDialog");
const { resetLayout } = await import("@/stores/layout");

/**
 * The action editor that a caller's action.add or action.edit with ask opens (ActionDialog, in the
 * app's outlet), saving through action.add / action.edit / action.remove. The daemon's answers
 * change the actions store the way its events would.
 */

const dialog = () => screen.queryByTestId("action-dialog");
const field = (id: string) => within(dialog() as HTMLElement).getByTestId<HTMLInputElement>(id);

/** Lets a picked item run (onCloseAutoFocus, the editor's microtask) and commands answer. */
async function settle(n = 3) {
  for (let i = 0; i < n; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

let nextId = 0;

/** The daemon's action.add / action.edit / action.remove, applied to the store as its events would; a name the project has (ignoring case) is refused. */
function fakeEditor() {
  daemon.handlers.set("action.add", (inv) => {
    const { name = "", command = "", icon = "play", project = "" } = inv.args;
    const taken = Object.values(useActionsStore.getState().byId).find((a) => a.projectId === project && a.name.toLowerCase() === name.toLowerCase());
    if (taken) throw refuse(`failed precondition: this project already has an action named "${taken.name}"`);
    const id = `a-new${String(++nextId).padStart(9, "0")}`;
    const ids = useActionsStore.getState().byProject[project] ?? [];
    const a = action(id, project, name, command, icon as ActionIconName, { onWorktreeCreate: inv.args["on-worktree-create"] === "true", position: ids.length });
    act(() => {
      useActionsStore.setState((s) => ({ byId: { ...s.byId, [id]: a }, byProject: { ...s.byProject, [project]: [...ids, id] } }));
    });
    return { message: "", resultJson: "" };
  });
  daemon.handlers.set("action.edit", (inv) => {
    const id = inv.args.action ?? "";
    act(() => {
      useActionsStore.setState((s) => {
        const a = s.byId[id];
        return a ? { byId: { ...s.byId, [id]: { ...a, ...(inv.args.command !== undefined ? { command: inv.args.command } : {}), ...(inv.args.name !== undefined ? { name: inv.args.name } : {}) } } } : {};
      });
    });
    return { message: "", resultJson: "" };
  });
  daemon.handlers.set("action.remove", (inv) => {
    const id = inv.args.action ?? "";
    act(() => {
      useActionsStore.setState((s) => {
        const a = s.byId[id];
        if (!a) return {};
        const { [id]: _gone, ...byId } = s.byId;
        return { byId, byProject: { ...s.byProject, [a.projectId]: (s.byProject[a.projectId] ?? []).filter((x) => x !== id) } };
      });
    });
    return { message: "", resultJson: "" };
  });
}

dropToasterTimers(); // before the file's hooks: the Toaster mounts on fake timers

beforeEach(() => {
  resetDaemon();
  resetLayout();
  seedWorld();
  seedActions();
  fakeEditor();
});

afterEach(() => {
  act(() => {
    dismissNotice();
  });
  cleanup();
});

// action.add or action.edit with ask (presentAskedActionEditor): the editor starts on what the call
// gave, its own Save answers the caller, and closing it without one is the user's no.
describe("the editor for a caller's ask", () => {
  const answers = () => invocationsOf("dialog.answered").map((i) => i.args);
  const ask = (name: "action.add" | "action.edit", params: Record<string, string>) => {
    act(() => {
      presentAskedActionEditor(name, { project: "repo-cf", id: "d1", window: "w1", ...params });
    });
  };

  beforeEach(() => {
    render(<AppDialogOutlet />);
  });

  it("starts on what the call gave, and its Save is the answer, with the mode the call gave", async () => {
    ask("action.add", { name: "Lint", command: "make lint", icon: "lint", mode: "background" });
    await settle();
    expect(dialog()?.dataset.mode).toBe("new");
    expect(field("action-name").value).toBe("Lint");
    expect(field("action-command").value).toBe("make lint");
    fireEvent.click(field("action-save"));
    await settle();
    expect(dialog()).toBeNull();
    expect(invocationsOf("action.add").map((i) => i.args)).toEqual([
      { name: "Lint", command: "make lint", icon: "lint", mode: "background", "on-worktree-create": "false", project: "repo-cf", dialog: "d1", window: "w1" },
    ]);
    // The run answered: closing said nothing more.
    expect(answers()).toEqual([]);
  });

  describe("closed while its Save runs", () => {
    /** The ask opened, Save pressed with action.add held, then Escape; `end` ends the run (a throw: the daemon's refusal). */
    async function closeWhileSaving(end: () => void) {
      const add = daemon.handlers.get("action.add");
      let release!: () => void;
      const released = new Promise<void>((r) => {
        release = r;
      });
      daemon.handlers.set("action.add", async (inv) => {
        await released;
        end();
        return add?.(inv) as never;
      });
      render(<Toaster />);
      ask("action.add", { name: "Lint", command: "make lint" });
      await settle();
      fireEvent.click(field("action-save"));
      await settle();
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
      await settle();
      expect(dialog()).toBeNull();
      // Its run answers the caller, not the close.
      expect(answers()).toEqual([]);
      release();
      await settle();
    }

    it("saved: the daemon's run was the caller's answer, and nothing more is said", async () => {
      await closeWhileSaving(() => undefined);
      expect(invocationsOf("action.add")).toHaveLength(1);
      expect(answers()).toEqual([]);
      expect(screen.queryByText("Could not save the action")).toBeNull();
    });

    it("refused: the caller hears the refusal, and a toast says it", async () => {
      await closeWhileSaving(() => {
        throw refuse('this project already has an action named "Lint"');
      });
      expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "refused", value: 'this project already has an action named "Lint"' }]);
      expect(screen.getByText("Could not save the action")).toBeTruthy();
    });
  });

  describe("refused while it shows", () => {
    async function refusedSave() {
      daemon.handlers.set("action.add", () => {
        throw refuse('this project already has an action named "Lint"');
      });
      ask("action.add", { name: "Lint", command: "make lint" });
      await settle();
      fireEvent.click(field("action-save"));
      await settle();
      expect(field("action-error").textContent).toBe('this project already has an action named "Lint"');
      // The refusal stays in it, and the caller waits on what the user does next.
      expect(answers()).toEqual([]);
    }

    it("then closed: the caller hears the refusal that it showed", async () => {
      await refusedSave();
      fireEvent.click(field("action-cancel"));
      await settle();
      expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "refused", value: 'this project already has an action named "Lint"' }]);
    });

    it("then edited, which takes the refusal away, then closed: the user's no", async () => {
      await refusedSave();
      fireEvent.change(field("action-name"), { target: { value: "Lint all" } });
      expect(screen.queryByTestId("action-error")).toBeNull();
      fireEvent.click(field("action-cancel"));
      await settle();
      expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "declined" }]);
    });
  });

  it("an edit saved as it was still answers, with the action as it is", async () => {
    ask("action.edit", { action: ACTION_IDS.build });
    await settle();
    fireEvent.click(field("action-save"));
    await settle();
    expect(invocationsOf("action.edit").map((i) => i.args)).toEqual([{ action: ACTION_IDS.build, name: "Build", project: "repo-cf", dialog: "d1", window: "w1" }]);
    expect(answers()).toEqual([]);
  });

  it("Cancel is the user's no, and so is a Delete, which saves nothing", async () => {
    ask("action.edit", { action: ACTION_IDS.build });
    await settle();
    fireEvent.click(field("action-cancel"));
    await settle();
    expect(dialog()).toBeNull();
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "declined" }]);
    ask("action.edit", { action: ACTION_IDS.build, id: "d2" });
    await settle();
    fireEvent.click(field("action-delete"));
    fireEvent.click(field("action-delete-yes"));
    await settle();
    expect(dialog()).toBeNull();
    expect(answers()).toEqual([
      { dialog: "d1", window: "w1", answer: "declined" },
      { dialog: "d2", window: "w1", answer: "declined" },
    ]);
  });

  it("a second ask while it is open is busy, and the open one stays as the user left it", async () => {
    ask("action.add", { name: "Lint" });
    await settle();
    fireEvent.change(field("action-command"), { target: { value: "make lint" } });
    ask("action.edit", { action: ACTION_IDS.build, id: "d2" });
    await settle();
    expect(answers()).toEqual([{ dialog: "d2", window: "w1", answer: "busy" }]);
    expect(dialog()?.dataset.mode).toBe("new");
    expect(field("action-command").value).toBe("make lint");
  });

  it("its caller going closes it, and nothing is answered", async () => {
    ask("action.add", { name: "Lint" });
    await settle();
    act(() => {
      closeAsked({ id: "d1", window: "w1" });
    });
    await settle();
    expect(dialog()).toBeNull();
    expect(answers()).toEqual([]);
  });
});
