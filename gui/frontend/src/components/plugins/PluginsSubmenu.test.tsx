import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadView } from "@/api/threads";

vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));

const { daemon, invocationsOf, menuItems, resetDaemon } = await import("@/test/daemonFakes");
const { ContextMenu, ContextMenuTrigger } = await import("@/components/ui/context-menu");
const { ShellRowMenu } = await import("@/components/sidebar/shell/ShellRowMenus");
const { ThreadHeader } = await import("@/components/thread/ThreadHeader");
const { layoutOf, pane, seedLayout, space, tab } = await import("@/test/shellLayout");
const { resetLayout } = await import("@/stores/layout");
const { useProjectsStore } = await import("@/stores/projects");
const { useThreadsStore } = await import("@/stores/threads");
const { useUiStore } = await import("@/stores/ui");
const { usePluginMenusStore } = await import("@/stores/pluginMenus");

const thread = (id: string, name: string) =>
  ({
    id,
    name,
    projectId: "web",
    worktreePath: "/src/web",
    workspaceId: "",
    projectIds: ["web"],
    checkoutPaths: [],
    branch: "",
    pendingWorktreePath: "",
    pendingMove: null,
    pinned: false,
    archivedAtMs: null,
    snoozedUntilMs: null,
    createdBy: "",
    createdByName: "",
    parentId: "",
  }) as unknown as ThreadView;

const PROJECT = { id: "web", name: "web", git: true, githubSlug: "", remotes: [], worktrees: [{ path: "/src/web", branch: "main", head: "a", isMain: true }] };

/** What command.list --menu thread offers s-2 (s-1 is offered nothing): two plugins, given out of name order. */
const S2_GROUPS = [
  {
    plugin: "tw",
    displayName: "Test Watcher",
    commands: [
      { name: "plugin.tw.run", title: "Run Tests Now", confirm: false, arg: "thread", available: true },
      { name: "plugin.tw.stop", title: "Stop Watching", confirm: true, arg: "thread", available: true },
    ],
  },
  { plugin: "gha", displayName: "GitHub Actions", commands: [{ name: "plugin.gha.rerun", title: "Rerun Failed Jobs", confirm: false, arg: "target", available: false, reason: "checks not fetched yet" }] },
];

beforeEach(async () => {
  resetDaemon();
  resetLayout();
  usePluginMenusStore.setState({ byKey: {} });
  await seedLayout(layoutOf([space(pane("p-1", [tab("t-1", "thread", "s-1"), tab("t-2", "thread", "s-2")]), "p-1")]));
  const all = [thread("s-1", "Fix the stale PR badge"), thread("s-2", "Tidy the docs")];
  useThreadsStore.setState({ byId: Object.fromEntries(all.map((t) => [t.id, t])), order: all.map((t) => t.id) });
  useProjectsStore.setState({ byId: { web: PROJECT } as never, order: ["web"] });
  useUiStore.setState({ selection: { kind: "thread", id: "s-1" } });
  daemon.handlers.set("command.list", (inv) => ({ message: "", resultJson: JSON.stringify({ items: inv.args.thread === "s-2" ? menuItems(S2_GROUPS) : [] }) }));
});

afterEach(() => {
  cleanup();
});

/** The menu's items, labels and separators in order ("—" a separator, "[name]" a label). */
function entries(menu: HTMLElement): string[] {
  return [...menu.querySelectorAll('[role="menuitem"], [role="separator"], [data-slot$="menu-label"]')].map((e) =>
    e.getAttribute("role") === "separator" ? "—" : e.getAttribute("role") === "menuitem" ? e.textContent : `[${e.textContent}]`,
  );
}

/** The sidebar row's right-click menu for thread id. */
function openRowMenu(id: string): HTMLElement {
  render(
    <ContextMenu>
      <ContextMenuTrigger data-testid="row">row</ContextMenuTrigger>
      <ShellRowMenu id={id} />
    </ContextMenu>,
  );
  fireEvent.contextMenu(screen.getByTestId("row"));
  return screen.getByTestId("row-menu");
}

async function openSub(trigger: HTMLElement, list: string): Promise<HTMLElement> {
  fireEvent.keyDown(trigger, { key: "ArrowRight" });
  return await waitFor(() => screen.getByTestId(list));
}

describe("Plugins ▸ in a thread's menus", () => {
  it("the row's menu, for a thread that is not the focused one: after Move to space, one group per plugin by name, its commands in order, … for one that asks first", async () => {
    const menu = openRowMenu("s-2");
    const trigger = await waitFor(() => within(menu).getByTestId("row-menu-plugins"));
    expect(invocationsOf("command.list").at(-1)?.args).toEqual({ menu: "thread", thread: "s-2" });
    const items = entries(menu).filter((e) => e !== "—" && !e.startsWith("["));
    expect(items.indexOf("Plugins")).toBe(items.indexOf("Move to space") + 1);
    const sub = await openSub(trigger, "row-menu-plugins-commands");
    // The daemon sorts the groups; the menu keeps its order.
    expect(entries(sub)).toEqual(["[Test Watcher]", "Run Tests Now", "Stop Watching…", "—", "[GitHub Actions]", "Rerun Failed Jobs"]);
  });

  it("a pick runs the command for the menu's thread, in that thread's context", async () => {
    const menu = openRowMenu("s-2");
    const sub = await openSub(await waitFor(() => within(menu).getByTestId("row-menu-plugins")), "row-menu-plugins-commands");
    fireEvent.click(within(sub).getByText("Run Tests Now"));
    await waitFor(() => {
      expect(invocationsOf("plugin.tw.run")).toHaveLength(1);
    });
    const [run] = invocationsOf("plugin.tw.run");
    expect(run?.args).toEqual({ thread: "s-2" });
    expect(run?.context.activeThreadId).toBe("s-2");
  });

  it("no Plugins item where no plugin offers the thread a command", async () => {
    const menu = openRowMenu("s-1");
    await waitFor(() => {
      expect(invocationsOf("command.list").at(-1)?.args).toEqual({ menu: "thread", thread: "s-1" });
    });
    await Promise.resolve();
    expect(within(menu).queryByTestId("row-menu-plugins")).toBeNull();
    expect(entries(menu)).not.toContain("Plugins");
  });

  it("the thread header's ⋯: Plugins after Move to space", async () => {
    render(<ThreadHeader threadId="s-2" paneId="p-1" />);
    fireEvent.pointerDown(screen.getByTestId("thread-header-menu-trigger"), { button: 0, ctrlKey: false });
    const menu = screen.getByTestId("thread-header-menu");
    const trigger = await waitFor(() => within(menu).getByTestId("menu-plugins"));
    const items = entries(menu).filter((e) => e !== "—" && !e.startsWith("["));
    expect(items.indexOf("Plugins")).toBe(items.indexOf("Move to space") + 1);
    const sub = await openSub(trigger, "menu-plugins-commands");
    expect(within(sub).getAllByTestId("menu-plugin-command").map((e) => e.getAttribute("data-command"))).toEqual(["plugin.tw.run", "plugin.tw.stop", "plugin.gha.rerun"]);
  });
});
