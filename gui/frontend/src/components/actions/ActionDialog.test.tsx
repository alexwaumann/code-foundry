import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionView } from "@/api/actions";

const deleteAction = vi.hoisted(() => vi.fn<(id: string, projectId: string) => Promise<string | null>>());
const saveAction = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<{ ok: true; value: null } | { ok: false; refusal: string | null }>>(() => Promise.resolve({ ok: true, value: null })));
vi.mock("@/stores/actionActions", async (orig) => ({ ...(await orig<typeof import("@/stores/actionActions")>()), deleteAction, saveAction }));

const { openActionEditor } = await import("./openActionDialog");
const { AppDialogOutlet } = await import("@/components/dialog/AppDialogOutlet");
const { dialogShows, openedDialogs } = await import("@/lib/openDialog");
const { useActionsStore } = await import("@/stores/actions");
type Target = Parameters<typeof openActionEditor>[0];

const testAction: ActionView = { id: "a-1", projectId: "web", name: "Test", command: "go test", icon: "test", inTerminal: true, onWorktreeCreate: false, position: 0 };

/** The editor as the app opens it (./openActionDialog.ts), in the app's outlet: by default on a-1. */
async function openEditor(target: Target = { mode: "edit", actionId: "a-1", projectId: "web", from: "thread" }): Promise<void> {
  await act(async () => {
    openActionEditor(target);
    await Promise.resolve();
  });
}

const editorOpen = () => dialogShows(openedDialogs.getState());

beforeEach(() => {
  useActionsStore.setState({ byId: { "a-1": testAction }, byProject: { web: ["a-1"] }, runs: {} });
  // The app's outlet: its going at the end of a test takes down what it drew (owner-gone).
  render(<AppDialogOutlet />);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the action editor", () => {
  it("a Delete whose removal event comes before action.remove answers does not read as deleted meanwhile", async () => {
    let answer: (v: string | null) => void = () => undefined;
    deleteAction.mockImplementation(
      () =>
        new Promise((resolve) => {
          // The daemon publishes the removal before it answers.
          useActionsStore.setState({ byId: {}, byProject: {} });
          answer = resolve;
        }),
    );
    await openEditor();
    fireEvent.click(screen.getByTestId("action-delete"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("action-delete-yes"));
      await Promise.resolve();
    });
    expect(deleteAction).toHaveBeenCalledWith("a-1", "web");
    expect(screen.queryByTestId("action-error")).toBeNull();
    await act(async () => {
      answer(null);
      await Promise.resolve();
    });
    expect(editorOpen()).toBe(false);
  });

  it("Delete… asks in a step of the same dialog; Back and Escape go back to the form as it was", async () => {
    await openEditor();
    const form = screen.getByTestId("action-form");
    const step = screen.getByTestId("action-delete-confirm");
    fireEvent.change(screen.getByTestId("action-name"), { target: { value: "Test all" } });
    fireEvent.click(screen.getByTestId("action-delete"));
    expect(step.dataset.shown).toBe("true");
    expect(form.dataset.shown).toBe("false");
    // The action as it is saved, not the draft.
    expect(step.textContent).toContain("Delete “Test”?");
    expect(step.textContent).toContain("It is gone for every thread in web.");
    fireEvent.click(screen.getByTestId("action-delete-back"));
    expect(form.dataset.shown).toBe("true");
    expect(screen.getByTestId<HTMLInputElement>("action-name").value).toBe("Test all");
    fireEvent.click(screen.getByTestId("action-delete"));
    fireEvent.keyDown(screen.getByTestId("action-dialog"), { key: "Escape" });
    expect(form.dataset.shown).toBe("true");
    expect(editorOpen()).toBe(true);
  });

  it("the delete step says that an action run on a new worktree no longer runs", async () => {
    useActionsStore.setState({ byId: { "a-1": { ...testAction, onWorktreeCreate: true } }, byProject: { web: ["a-1"] }, runs: {} });
    await openEditor();
    fireEvent.click(screen.getByTestId("action-delete"));
    expect(screen.getByTestId("action-delete-confirm").textContent).toContain("It is gone for every thread in web, and no longer runs when a worktree is created.");
  });

  // WebKit does not focus a button on click: after clicking an icon tile or the switch, the
  // keyboard is on the dialog's content (outside the form), and Cmd+Enter must still save.
  it.each([
    ["the dialog's content", () => screen.getByTestId("action-dialog")],
    ["an icon tile", () => screen.getAllByTestId("action-icon")[2] as HTMLElement],
    ["the switch", () => screen.getByTestId("action-on-create")],
    ["the Name field", () => screen.getByTestId("action-name")],
  ])("Cmd+Enter saves from %s", async (_n, el) => {
    await openEditor();
    await act(async () => {
      fireEvent.keyDown(el(), { key: "Enter", metaKey: true });
      await Promise.resolve();
    });
    expect(saveAction).toHaveBeenCalledTimes(1);
    expect(saveAction).toHaveBeenCalledWith({ projectId: "web", actionId: "a-1" }, { name: "Test", command: "go test", icon: "test", onWorktreeCreate: false }, {}, undefined);
  });

  it("the icon tiles are one radio group: one tab stop, arrow keys move the choice", async () => {
    await openEditor();
    const tiles = screen.getAllByTestId("action-icon");
    const group = screen.getByRole("radiogroup", { name: "Icon" });
    expect(group).toBe(screen.getByTestId("action-icons"));
    // Radix's roving focus: the group is the one tab stop and hands the focus to the checked tile.
    expect(group.getAttribute("tabindex")).toBe("0");
    expect(tiles.map((t) => t.getAttribute("tabindex"))).toEqual(["-1", "-1", "-1", "-1", "-1", "-1"]);
    const test = tiles[1] as HTMLElement;
    expect(test.dataset.icon).toBe("test");
    expect(test.getAttribute("aria-checked")).toBe("true");
    act(() => {
      test.focus();
    });
    fireEvent.keyDown(test, { key: "ArrowRight" });
    await waitFor(() => {
      expect(tiles[2]?.getAttribute("aria-checked")).toBe("true");
    });
    expect(document.activeElement).toBe(tiles[2]);
    expect(test.getAttribute("aria-checked")).toBe("false");
    await act(async () => {
      fireEvent.keyDown(tiles[2] as HTMLElement, { key: "Enter", metaKey: true });
      await Promise.resolve();
    });
    expect(saveAction).toHaveBeenCalledWith({ projectId: "web", actionId: "a-1" }, { name: "Test", command: "go test", icon: "lint", onWorktreeCreate: false }, {}, undefined);
  });

  // e2e/actions.spec.ts's icon tiles test, whose dialog opened from the Projects page.
  it("a new action's icon starts on Play; arrows wrap at the ends, End goes to the last, a click picks", async () => {
    await openEditor({ mode: "new", projectId: "web", from: "projects" });
    const tile = (icon: string) => document.querySelector<HTMLElement>(`[data-testid="action-icon"][data-icon="${icon}"]`) as HTMLElement;
    const checked = () => document.querySelector('[data-testid="action-icon"][aria-checked="true"]')?.getAttribute("data-icon");
    const press = async (key: string) => {
      fireEvent.keyDown(document.activeElement as HTMLElement, { key });
      // Radix's roving focus moves on a timer.
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
    };
    expect(checked()).toBe("play");
    act(() => {
      tile("play").focus();
    });
    await press("ArrowRight");
    expect(document.activeElement).toBe(tile("test"));
    expect(checked()).toBe("test");
    await press("ArrowRight");
    expect(checked()).toBe("lint");
    await press("ArrowLeft");
    expect(checked()).toBe("test");
    // End focuses the last tile; ArrowRight from there wraps to the first.
    await press("End");
    expect(document.activeElement).toBe(tile("debug"));
    await press("ArrowRight");
    expect(checked()).toBe("play");
    await press("ArrowLeft");
    expect(checked()).toBe("debug");
    fireEvent.click(tile("build"));
    expect(checked()).toBe("build");
  });

  it("Cmd+Enter on the delete step presses its Delete, not Save", async () => {
    deleteAction.mockResolvedValue(null);
    await openEditor();
    fireEvent.click(screen.getByTestId("action-delete"));
    await act(async () => {
      fireEvent.keyDown(screen.getByTestId("action-dialog"), { key: "Enter", metaKey: true });
      await Promise.resolve();
    });
    expect(saveAction).not.toHaveBeenCalled();
    expect(deleteAction).toHaveBeenCalledWith("a-1", "web");
  });

  it("a refusal goes, with the Name field's red state, once the user edits the name", async () => {
    saveAction.mockImplementationOnce(() => Promise.resolve({ ok: false, refusal: 'this project already has an action named "Test"' }));
    await openEditor({ mode: "new", projectId: "web", from: "thread" });
    const name = screen.getByTestId<HTMLInputElement>("action-name");
    fireEvent.change(name, { target: { value: "test" } });
    fireEvent.change(screen.getByTestId("action-command"), { target: { value: "true" } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("action-save"));
      await Promise.resolve();
    });
    expect(screen.getByTestId("action-error").textContent).toBe('this project already has an action named "Test"');
    expect(name.getAttribute("aria-invalid")).toBe("true");
    fireEvent.change(name, { target: { value: "test 2" } });
    expect(screen.queryByTestId("action-error")).toBeNull();
    expect(name.hasAttribute("aria-invalid")).toBe(false);
  });

  it("an action deleted elsewhere while the editor is open says so and cannot be saved", async () => {
    await openEditor();
    act(() => {
      useActionsStore.setState({ byId: {}, byProject: {} });
    });
    expect(screen.getByTestId("action-error").textContent).toBe("This action was deleted.");
    expect(screen.getByTestId<HTMLButtonElement>("action-save").disabled).toBe(true);
  });
});
