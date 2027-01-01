import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: (o: { count: number; estimateSize: (i: number) => number; getItemKey: (i: number) => string | number }) => {
    const items: { index: number; key: string | number; start: number; size: number; end: number }[] = [];
    let at = 0;
    for (let i = 0; i < o.count; i++) {
      const size = o.estimateSize(i);
      items.push({ index: i, key: o.getItemKey(i), start: at, size, end: at + size });
      at += size;
    }
    return { getVirtualItems: () => items, getTotalSize: () => at, measure: () => undefined, scrollToIndex: () => undefined, scrollToOffset: () => undefined, range: null };
  },
}));
vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
vi.mock("@/api/events", async (orig) => ({ ...(await orig<typeof import("@/api/events")>()), currentClientId: () => "w1" }));

const { CommandPalette } = await import("./CommandPalette");
const { invocationsOf, resetDaemon } = await import("@/test/daemonFakes");
const { showView } = await import("@/stores/views");
const { closeAsked } = await import("@/stores/askedDialog");
const { requestConfirm, answerConfirm } = await import("@/stores/confirm");
const { useUiStore } = await import("@/stores/ui");

/** A plugin's pick (picker.show): its own rows on the go-to list, answered in dialog.answered. */

const ITEMS = JSON.stringify([
  { id: "main", name: "main", icon: "git-branch", detail: "2 days ago", group: "Local" },
  { id: "fix", name: "fix/login", group: "Local", disabled: "Checked out elsewhere" },
  { id: "origin/main", name: "origin/main", detail: "an hour ago", group: "Remote" },
]);
const rows = () => screen.queryAllByTestId("goto-row");
const keys = () => rows().map((r) => r.dataset.key);
const input = () => screen.getByTestId<HTMLInputElement>("goto-input");
const answers = () => invocationsOf("dialog.answered").map((i) => [i.args.answer, i.args.value].filter(Boolean).join(":"));

async function pick(params: Record<string, string> = {}) {
  render(<CommandPalette />);
  act(() => {
    showView("picker.show", { id: "d1", window: "w1", caller: "Branches", title: "Switch branch", placeholder: "Branch name…", items: ITEMS, ...params });
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

beforeEach(() => {
  resetDaemon();
});
afterEach(() => {
  act(() => {
    useUiStore.getState().closePalette();
    answerConfirm(false);
  });
  cleanup();
});

describe("a plugin's pick", () => {
  it("shows its title, placeholder, groups and greyed rows, and Enter answers with the row", async () => {
    await pick();
    expect(screen.getByTestId("goto-pick").textContent).toBe("Switch branch");
    expect(input().placeholder).toBe("Branch name…");
    expect(screen.getAllByTestId("goto-group").map((g) => g.textContent)).toEqual(["Local", "Remote"]);
    expect(keys()).toEqual(["main", "fix", "origin/main"]);
    expect(rows()[1]?.querySelector("[data-dimmed]")).toBeTruthy();
    expect(screen.getByTestId("goto-row-reason").textContent).toBe("Checked out elsewhere");
    expect(screen.getByTestId("goto-hints").textContent).toContain("⏎pick");
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(answers()).toEqual(["done:main"]);
    expect(useUiStore.getState().palette.open).toBe(false);
  });

  it.each([
    [{}, "Branches: Switch branch"],
    [{ title: "" }, "Branches"],
    [{ caller: "" }, "Switch branch"],
  ])("is named for a screen reader by the plugin, then its title: %o", async (params, name) => {
    await pick(params);
    expect(screen.getByRole("dialog", { name })).toBeTruthy();
  });

  it("filters by name, and a greyed row is not picked", async () => {
    await pick();
    fireEvent.change(input(), { target: { value: "fix" } });
    expect(keys()).toEqual(["fix"]);
    fireEvent.keyDown(input(), { key: "Enter" });
    fireEvent.click(rows()[0] as HTMLElement);
    expect(answers()).toEqual([]);
    expect(useUiStore.getState().palette.open).toBe(true);
  });

  it("closed without a pick declines with how: Escape, or close for anything else; a caller that goes closes it, and hears nothing", async () => {
    await pick();
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(answers()).toEqual(["declined:escape"]);
    expect(useUiStore.getState().palette.open).toBe(false);
    resetDaemon();
    await pick({ id: "d4" });
    act(() => {
      useUiStore.getState().closePalette();
    });
    expect(answers()).toEqual(["declined:close"]);
    resetDaemon();
    await pick({ id: "d2" });
    act(() => {
      closeAsked({ id: "d2", window: "w1" });
    });
    expect(useUiStore.getState().palette.open).toBe(false);
    expect(answers()).toEqual([]);
  });

  it("takes over neither the palette nor a dialog the user has open: busy", async () => {
    render(<CommandPalette />);
    act(() => {
      useUiStore.getState().openThreadsPalette("");
    });
    await pick();
    expect(answers()).toEqual(["busy"]);
    expect(useUiStore.getState().palette.page).toBe("threads");
    act(() => {
      useUiStore.getState().closePalette();
    });
    resetDaemon();
    void requestConfirm({ title: "Delete?", message: "", confirmLabel: "Delete" });
    await pick({ id: "d3" });
    expect(answers()).toEqual(["busy"]);
    expect(useUiStore.getState().palette.open).toBe(false);
  });

  it("rows it cannot read: the window says it could not show them", async () => {
    await pick({ items: "[]" });
    expect(answers()).toEqual(["declined:the pick's rows are not a list of rows with an id and a name"]);
  });
});
