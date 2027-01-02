import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UndoView } from "@/api/undo";
import type { Notice } from "@/lib/notify";

const invokeCommand = vi.hoisted(() => vi.fn());
vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), invokeCommand }));
const notify = vi.hoisted(() => vi.fn<(n: Notice) => string>(() => "id"));
const dismissNotice = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notify", () => ({ notify, notifyProgress: vi.fn(), dismissNotice }));
const { startUndos, offerUndo, applyUndoEvent, useUndosStore } = await import("./undos");
const { runCommandForResult } = await import("./commands");
const { dismissUndo, UNDO_TOAST_ID, undoShowing } = await import("./undoToast");
const { installKeybindings } = await import("@/keys/bindings");

const removed: UndoView = { id: "u-000000000001", label: "Removed api from “Shop”", action: "Undo" };
const invoked = () => invokeCommand.mock.calls.map((c) => ({ name: c[0] as string, args: c[2] as Record<string, string> }));
const toasts = () => notify.mock.calls.map((c) => c[0]);

let stop: () => void = () => {};
beforeEach(() => {
  vi.clearAllMocks();
  invokeCommand.mockResolvedValue({ message: "removed api; workspace Shop", resultJson: "", undo: removed });
  stop = startUndos();
});
afterEach(() => {
  stop();
});

describe("the daemon's undo in the window", () => {
  it("is offered in the toast in place of the success toast, and its Undo runs undo.run", async () => {
    await runCommandForResult("workspace.edit", { workspace: "w-1", "remove-project": "api" });
    expect(toasts().map((t) => [t.id, t.title, t.action?.label, t.action?.chord])).toEqual([[UNDO_TOAST_ID, "Removed api from “Shop”", "Undo", "cmd+z"]]);
    invokeCommand.mockResolvedValueOnce({ message: "undid: Removed api from “Shop”", resultJson: "" });
    toasts()[0]?.action?.onClick();
    await vi.waitFor(() => {
      expect(invoked().at(-1)).toEqual({ name: "undo.run", args: { undo: "u-000000000001" } });
    });
    // undo.run's answer offers nothing again, and says nothing where all came back.
    expect(toasts()).toHaveLength(1);
  });

  it("says what a partial undo left as it is", async () => {
    offerUndo(removed);
    invokeCommand.mockResolvedValueOnce({ message: "put back 1 of 2 of Edited “Shop”; left as it is: primary: new threads start in docs since", resultJson: "", exitCode: 1 });
    toasts()[0]?.action?.onClick();
    await vi.waitFor(() => {
      expect(toasts().at(-1)).toEqual(expect.objectContaining({ level: "warning", title: "Removed api from “Shop”", description: expect.stringContaining("left as it is") as unknown }));
    });
  });

  it("is drawn as the window's look says, while taking it back keeps the undo's own words", async () => {
    const learned: UndoView = { id: "u-000000000002", label: "Learned from your corrections", action: "Undo" };
    offerUndo(learned, { title: "Learned “Wails”", level: "neutral", icon: "icon" });
    expect(toasts().map((t) => [t.id, t.title, t.level, t.icon, t.action?.chord])).toEqual([[UNDO_TOAST_ID, "Learned “Wails”", "neutral", "icon", "cmd+z"]]);
    applyUndoEvent([learned]);
    expect(JSON.stringify(useUndosStore.getState().list)).not.toContain("Wails");
    invokeCommand.mockRejectedValueOnce(new Error("the undo u-000000000002 was used already"));
    toasts()[0]?.action?.onClick();
    await vi.waitFor(() => {
      expect(toasts().at(-1)).toEqual(expect.objectContaining({ level: "error", title: "Learned from your corrections" }));
    });
  });

  it("goes once the events stream's list no longer has it, and not before the list had it", () => {
    offerUndo(removed);
    applyUndoEvent([]); // the list from before the change
    expect(dismissNotice).not.toHaveBeenCalled();
    applyUndoEvent([removed]);
    expect(useUndosStore.getState().list).toEqual([removed]);
    applyUndoEvent([]); // used elsewhere, or ran out
    expect(dismissNotice).toHaveBeenCalledWith(UNDO_TOAST_ID);
    expect(undoShowing()).toBe(false);
  });

  it("says so, under the change's words, when the undo was refused", async () => {
    offerUndo(removed);
    invokeCommand.mockRejectedValueOnce(new Error("the undo u-000000000001 was used already"));
    toasts()[0]?.action?.onClick();
    await vi.waitFor(() => {
      expect(toasts().at(-1)).toEqual(expect.objectContaining({ level: "error", title: "Removed api from “Shop”", description: expect.stringContaining("was used already") as unknown }));
    });
    expect(toasts().filter((t) => t.level === "error")).toHaveLength(1);
  });

  it("is not offered for an undo's own way back", async () => {
    await runCommandForResult("workspace.edit", { workspace: "w-1", "add-project": "api" }, { undo: true });
    expect(toasts().some((t) => t.id === UNDO_TOAST_ID)).toBe(false);
  });
});

describe("a change made in a dialog (Ember's memory panel)", () => {
  let uninstall: () => void = () => {};
  beforeEach(() => {
    uninstall = installKeybindings();
  });
  afterEach(() => {
    dismissUndo();
    uninstall();
    document.body.innerHTML = "";
  });
  const dialog = (): HTMLElement => {
    document.body.insertAdjacentHTML("beforeend", '<div data-slot="dialog-content" data-state="open"></div>');
    return document.body.lastElementChild as HTMLElement;
  };
  /** Whether the toast draws cmd+z: it does only where the key reaches it (keys/bindings.ts undoTakes). */
  const chordWorks = () => toasts().at(-1)?.action?.chordWorks?.now();

  it("offers cmd+z in the dialog it was run in while that dialog is on top, and once it is gone", async () => {
    const panel = dialog();
    await runCommandForResult("ember.memory.remove", { id: "m-1" });
    expect(chordWorks()).toBe(true);
    const over = dialog();
    await vi.waitFor(() => {
      expect(chordWorks()).toBe(false);
    });
    over.remove();
    await vi.waitFor(() => {
      expect(chordWorks()).toBe(true);
    });
    panel.remove();
    await vi.waitFor(() => {
      expect(chordWorks()).toBe(true);
    });
  });

  it("leaves cmd+z to a dialog that opened while the command ran", async () => {
    let answer: (v: unknown) => void = () => undefined;
    invokeCommand.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const run = runCommandForResult("ember.memory.remove", { id: "m-1" });
    dialog();
    answer({ message: "Forgot Ember memory m-1", resultJson: "", undo: removed });
    await run;
    expect(toasts().at(-1)?.id).toBe(UNDO_TOAST_ID);
    expect(chordWorks()).toBe(false);
  });
});
