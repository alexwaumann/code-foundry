import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadView } from "@/api/threads";

// Plugins ▸ in a tab's right-click menu (TabPluginsItems): every tab about one pull request or one
// thread offers that pull request's or thread's plugin commands, near the top, before the closes.
vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));

const { daemon, invocationsOf, menuItems, resetDaemon } = await import("@/test/daemonFakes");
const { TabContextMenu } = await import("./PaneTabStrip");
const { layoutOf, pane, row, seedLayout, space, tab } = await import("@/test/shellLayout");
const { resetLayout, useLayoutStore } = await import("@/stores/layout");
const { usePluginMenusStore } = await import("@/stores/pluginMenus");
const { usePluginsStore } = await import("@/stores/plugins");
const { useProjectsStore } = await import("@/stores/projects");
const { useThreadsStore } = await import("@/stores/threads");
const { useUiStore } = await import("@/stores/ui");

const thread = {
  id: "s-1",
  name: "Tidy the docs",
  projectId: "web",
  worktreePath: "/src/web",
  workspaceId: "",
  projectIds: ["web"],
  checkoutPaths: [],
  branch: "",
  pendingWorktreePath: "",
  pendingMove: null,
  pinned: false,
  status: "idle",
  createdBy: "",
  createdByName: "",
  parentId: "",
  archivedAtMs: null,
  snoozedUntilMs: null,
  linkedPullRequests: [],
} as unknown as ThreadView;

const PROJECT = { id: "web", name: "web", git: true, githubSlug: "", remotes: [], worktrees: [{ path: "/src/web", branch: "main", head: "a", isMain: true }] };

const surface = (id: string, scope: string) => ({ id, title: id, icon: "sparkles", scope, when: "", showCommand: `plugin.hello.show.${id}`, kind: `plugin.hello.${id}` });

/** Hello offers pull request o/r#7 one command and thread s-1 one; nothing else is offered anything. */
const PR_GROUPS = [{ plugin: "hello", displayName: "Hello", commands: [{ name: "plugin.hello.greet-pr", title: "Greet Pull Request", confirm: false, arg: "pr", available: true }] }];
const THREAD_GROUPS = [{ plugin: "hello", displayName: "Hello", commands: [{ name: "plugin.hello.mark", title: "Mark Thread", confirm: true, arg: "thread", available: true }] }];

beforeEach(async () => {
  resetDaemon();
  resetLayout();
  usePluginMenusStore.setState({ byKey: {} });
  useThreadsStore.setState({ byId: { "s-1": thread }, order: ["s-1"], loaded: true });
  useProjectsStore.setState({ byId: { web: PROJECT } as never, order: ["web"] });
  usePluginsStore.setState({ byName: { hello: { name: "hello", displayName: "Hello", surfaces: [surface("demo", "thread"), surface("board", "global")] } } as never, order: ["hello"], loaded: true });
  useUiStore.setState({ selection: { kind: "thread", id: "s-1" } as never });
  daemon.handlers.set("command.list", (inv) => ({
    message: "",
    resultJson: JSON.stringify({ items: menuItems(inv.args.repo === "o/r" && inv.args.number === "7" ? PR_GROUPS : inv.args.thread === "s-1" ? THREAD_GROUPS : []) }),
  }));
  await seedLayout(
    layoutOf([
      space(
        row("s-r", [
          pane("p-1", [tab("t-th", "thread", "s-1", { key: "thread:s-1" })]),
          pane("p-2", [
            tab("t-pr", "pullrequest", "", { key: "pr:O/R#7", params: { slug: "O/R", number: "7" } }),
            tab("t-diff", "prdiff", "", { key: "prdiff:o/r#7", params: { slug: "o/r", number: "7" } }),
            tab("t-other", "pullrequest", "", { key: "pr:o/r#8", params: { slug: "o/r", number: "8" } }),
            tab("t-ppr", "plugin.hello.demo", "", { key: "plugin.hello.demo:pr", params: { scope: "pr:o/r#7" } }),
            tab("t-demo", "plugin.hello.demo", "s-1", { key: "plugin.hello.demo:s-1" }),
            tab("t-board", "plugin.hello.board", "", { key: "plugin.hello.board" }),
            tab("t-prs", "prs", "", { key: "prs" }),
          ]),
        ]),
        "p-1",
      ),
    ]),
  );
});

afterEach(() => {
  cleanup();
  resetLayout();
  usePluginsStore.setState({ byName: {}, order: [] });
});

function openMenu(id: string): HTMLElement {
  const t = useLayoutStore.getState().tabs[id];
  if (!t) throw new Error(id);
  render(
    <TabContextMenu tab={t}>
      <div data-testid="trigger">tab</div>
    </TabContextMenu>,
  );
  fireEvent.contextMenu(screen.getByTestId("trigger"));
  return screen.getByTestId("shell-tab-menu");
}

/** The menu's items and separators in order ("—" a separator, "[x]" a label). */
function entries(menu: HTMLElement): string[] {
  return [...menu.querySelectorAll('[role^="menuitem"], [role="separator"], [data-slot$="menu-label"]')].map((e) =>
    e.getAttribute("role") === "separator" ? "—" : e.getAttribute("role")?.startsWith("menuitem") ? e.textContent : `[${e.textContent}]`,
  );
}

async function openSub(menu: HTMLElement): Promise<HTMLElement> {
  const trigger = await waitFor(() => within(menu).getByTestId("tab-menu-plugins"));
  fireEvent.keyDown(trigger, { key: "ArrowRight" });
  return await waitFor(() => screen.getByTestId("tab-menu-plugins-commands"));
}

describe("Plugins ▸ in a tab's right-click menu", () => {
  it.each([
    ["the app's pull request tab (its slug in any case)", "t-pr"],
    ["the pull request's diff tab", "t-diff"],
    ["a plugin page opened for the pull request", "t-ppr"],
  ])("%s: first, then a separator, then the menu it had; the pull request's commands", async (_name, id) => {
    const menu = openMenu(id);
    await waitFor(() => within(menu).getByTestId("tab-menu-plugins"));
    expect(invocationsOf("command.list").at(-1)?.args).toEqual({ menu: "pr", repo: "o/r", number: "7" });
    const items = entries(menu);
    expect(items.slice(0, 2)).toEqual(["Plugins", "—"]);
    expect(items.slice(-2)).toEqual(["Close⌘W", "Close others"]);
    const sub = await openSub(menu);
    expect(entries(sub)).toEqual(["[Hello]", "Greet Pull Request"]);
  });

  it("a pick runs the command for the tab's pull request", async () => {
    const sub = await openSub(openMenu("t-pr"));
    fireEvent.click(within(sub).getByText("Greet Pull Request"));
    await waitFor(() => {
      expect(invocationsOf("plugin.hello.greet-pr")).toHaveLength(1);
    });
    expect(invocationsOf("plugin.hello.greet-pr")[0]?.args).toEqual({ pr: "o/r#7" });
  });

  it("a thread page linked to a thread offers that thread's, … for one that asks first", async () => {
    const menu = openMenu("t-demo");
    const sub = await openSub(menu);
    expect(invocationsOf("command.list").at(-1)?.args).toEqual({ menu: "thread", thread: "s-1" });
    expect(entries(sub)).toEqual(["[Hello]", "Mark Thread…"]);
    expect(entries(menu).slice(0, 2)).toEqual(["Plugins", "—"]);
  });

  it.each([
    ["a pull request no plugin offers anything", "t-other", true],
    ["a plugin page about neither", "t-board", false],
    ["an app page about neither", "t-prs", false],
  ])("none for %s, and no separator for it", async (_name, id, asks) => {
    const menu = openMenu(id);
    if (asks) {
      await waitFor(() => {
        expect(invocationsOf("command.list").at(-1)?.args).toEqual({ menu: "pr", repo: "o/r", number: "8" });
      });
      await Promise.resolve();
    } else {
      expect(invocationsOf("command.list")).toHaveLength(0);
    }
    expect(within(menu).queryByTestId("tab-menu-plugins")).toBeNull();
    expect(entries(menu)[0]).not.toBe("—");
  });

  it("a thread's own tab keeps its thread menu's one Plugins ▸", async () => {
    const menu = openMenu("t-th");
    await waitFor(() => {
      expect(invocationsOf("command.list").at(-1)?.args).toEqual({ menu: "thread", thread: "s-1" });
    });
    await waitFor(() => {
      expect(entries(menu).filter((e) => e === "Plugins")).toHaveLength(1);
    });
    expect(within(menu).queryByTestId("tab-menu-plugins")).toBeNull();
  });
});
