import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ShellListThread } from "@/lib/shellSections";

/** Where a rename starts (docs/notes/rename-flow.md): the thread's row revealed, or the palette's prompt. */

const list = vi.hoisted(() => ({ threads: [] as ShellListThread[] }));
vi.mock("./shellList", async () => {
  const { useUiStore } = await import("./ui");
  const { useShellSidebarStore } = await import("./shellSidebar");
  return {
    getShellListThreads: () => list.threads,
    getShellListOptions: () => {
      const ui = useUiStore.getState();
      const prefs = useShellSidebarStore.getState();
      return {
        currentSpaceId: "sp-a",
        needsScope: "space",
        needsCollapsed: prefs.needsCollapsed,
        activeCollapsed: prefs.activeCollapsed,
        workingCollapsed: ui.workingCollapsed,
        snoozedCollapsed: ui.snoozedCollapsed,
        archivedCollapsed: ui.archivedCollapsed,
        openThreadId: null,
      };
    },
  };
});

const { renameRowListed, revealAndRename } = await import("./sidebarRename");
const { useUiStore } = await import("./ui");
const { useShellSidebarStore } = await import("./shellSidebar");

const t = (id: string, o: Partial<ShellListThread> = {}): ShellListThread => ({ id, pinned: false, group: "idle", archivedAtMs: null, snoozedUntilMs: null, spaceId: "sp-a", ...o });

const THREADS = [
  t("idle"),
  t("busy", { group: "working" }),
  t("later", { snoozedUntilMs: Date.now() + 60_000 }),
  t("old", { archivedAtMs: 1 }),
  t("asks", { group: "prompt" }),
  t("child", { hidden: true }),
  t("there", { spaceId: "sp-b" }),
];

const CLOSED = { workingCollapsed: true, snoozedCollapsed: true, archivedCollapsed: true };

beforeEach(() => {
  list.threads = THREADS;
  useUiStore.setState({ renamingThreadId: null, sidebarExpanded: true, workingCollapsed: false, snoozedCollapsed: true, archivedCollapsed: true });
  useUiStore.getState().closePalette();
  useShellSidebarStore.setState({ needsCollapsed: false, activeCollapsed: false });
});

/** Lets the deferred palette open. */
const settle = () => new Promise<void>((r) => {
    queueMicrotask(r);
  });

describe("revealAndRename", () => {
  it.each([
    { name: "a row in Active", id: "idle", ui: {}, prefs: {}, opened: {} },
    { name: "a row under a collapsed Working", id: "busy", ui: CLOSED, prefs: {}, opened: { workingCollapsed: false, snoozedCollapsed: true, archivedCollapsed: true } },
    { name: "a row under a collapsed Snoozed", id: "later", ui: CLOSED, prefs: {}, opened: { workingCollapsed: true, snoozedCollapsed: false, archivedCollapsed: true } },
    { name: "a row under a collapsed Archived", id: "old", ui: CLOSED, prefs: {}, opened: { workingCollapsed: true, snoozedCollapsed: true, archivedCollapsed: false } },
    { name: "a row under a collapsed Needs you", id: "asks", ui: {}, prefs: { needsCollapsed: true, activeCollapsed: true }, opened: { needsCollapsed: false, activeCollapsed: true } },
    { name: "a row under a collapsed Active", id: "idle", ui: {}, prefs: { needsCollapsed: true, activeCollapsed: true }, opened: { needsCollapsed: true, activeCollapsed: false } },
    { name: "a row while the sidebar is the rail", id: "idle", ui: { sidebarExpanded: false }, prefs: {}, opened: { sidebarExpanded: true } },
  ])("$name: its section opens and the row renames", async ({ id, ui, prefs, opened }) => {
    useUiStore.setState(ui);
    useShellSidebarStore.setState(prefs);
    revealAndRename(id);
    await settle();
    expect(useUiStore.getState().renamingThreadId).toBe(id);
    expect(useUiStore.getState().palette.open).toBe(false);
    const after = { ...useUiStore.getState(), ...useShellSidebarStore.getState() };
    expect(after).toMatchObject(opened);
    expect(renameRowListed(id)).toBe(true);
  });

  it.each([
    { name: "a child thread", id: "child" },
    { name: "a thread of another space that Needs you does not list", id: "there" },
    { name: "a thread the list does not know", id: "gone" },
  ])("$name: the palette's Rename Thread prompt, and no inline rename", async ({ id }) => {
    revealAndRename(id);
    await settle();
    const ui = useUiStore.getState();
    expect(ui.renamingThreadId).toBeNull();
    expect(ui.palette).toMatchObject({ open: true, commandName: "thread.rename", context: { activeThreadId: id } });
  });
});

describe("renameRowListed", () => {
  it.each([
    { name: "a row in an open section", id: "idle", ui: {}, want: true },
    { name: "a row under a collapsed footer", id: "busy", ui: { workingCollapsed: true }, want: false },
    { name: "the rail draws no list", id: "idle", ui: { sidebarExpanded: false }, want: false },
    { name: "a child thread", id: "child", ui: {}, want: false },
  ])("$name: $want", ({ id, ui, want }) => {
    useUiStore.setState(ui);
    expect(renameRowListed(id)).toBe(want);
  });
});
