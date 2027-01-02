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
const { UNDO_TOAST_ID, undoShowing } = await import("./undoToast");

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
