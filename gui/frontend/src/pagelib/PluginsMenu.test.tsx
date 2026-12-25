import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Command } from "./operations";

/** What the read command.list gives, by its arguments as JSON; nothing for others. */
const offered = new Map<string, { items: Command[] }>();
const reads: unknown[] = [];
const invoke = vi.fn<(...args: unknown[]) => Promise<unknown>>(() => Promise.resolve({ ok: true, data: null, message: "Hello, o/r#7!" }));

vi.mock("./client", () => ({ client: { invoke: (...args: unknown[]) => invoke(...args) } }));
vi.mock("./view", () => ({
  useResource: (name: string, args: unknown) => {
    reads.push([name, args]);
    return { loading: false, ...(args ? { data: offered.get(JSON.stringify(args)) ?? { items: [] } } : {}) };
  },
}));

const { PluginsMenu } = await import("./PluginsMenu");
const { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } = await import("@/components/ui/dropdown-menu");
const { ContextMenu, ContextMenuContent, ContextMenuTrigger } = await import("@/components/ui/context-menu");

const items: Command[] = [
  { name: "plugin.tw.run", title: "Run Tests Now", kind: "action", category: "Test Watcher", args: [], result: [], plugin: "tw", arg: "pr" },
  { name: "plugin.tw.stop", title: "Stop Watching", kind: "action", category: "Test Watcher", args: [], result: [], confirm: true, plugin: "tw", arg: "pr" },
  { name: "plugin.gha.rerun", title: "Rerun Failed Jobs", kind: "action", category: "GitHub Actions", args: [], result: [], plugin: "gha", arg: "pr", unavailable: "checks not known yet" },
];

beforeEach(() => {
  offered.clear();
  reads.length = 0;
  invoke.mockClear();
  offered.set(JSON.stringify({ menu: "pr", repo: "o/r", number: 7 }), { items });
});

afterEach(cleanup);

/** The items, labels and separators of a menu in order ("—" a separator, "[name]" a label). */
function entries(menu: Element): string[] {
  return [...menu.querySelectorAll('[role="menuitem"], [role="separator"], [data-slot$="menu-label"]')].map((e) =>
    e.getAttribute("role") === "separator" ? "—" : e.getAttribute("role") === "menuitem" ? e.textContent : `[${e.textContent}]`,
  );
}

/** A page's own ⋯ menu with an item of its own and Plugins ▸ for target, open. */
function dropdown(props: Parameters<typeof PluginsMenu>[0]): HTMLElement {
  render(
    <DropdownMenu open>
      <DropdownMenuTrigger>⋯</DropdownMenuTrigger>
      <DropdownMenuContent data-testid="menu">
        <DropdownMenuItem>Copy link</DropdownMenuItem>
        <PluginsMenu {...props} />
      </DropdownMenuContent>
    </DropdownMenu>,
  );
  return screen.getByTestId("menu");
}

async function openPlugins(menu: HTMLElement): Promise<Element> {
  const trigger = menu.querySelector("[data-plugins-menu]");
  if (!trigger) throw new Error("no Plugins item");
  fireEvent.keyDown(trigger, { key: "ArrowRight" });
  return await waitFor(() => {
    const sub = document.querySelector("[data-plugins-menu-items]");
    if (!sub) throw new Error("no submenu");
    return sub;
  });
}

describe("PluginsMenu", () => {
  it("reads the target's actions: a thread by its id, a pull request by repo and number", () => {
    dropdown({ target: { thread: "s-1" } });
    cleanup();
    dropdown({ target: { repo: "o/r", number: 7 } });
    expect(reads).toContainEqual(["command.list", { menu: "thread", thread: "s-1" }]);
    expect(reads).toContainEqual(["command.list", { menu: "pr", repo: "o/r", number: 7 }]);
  });

  it("is Plugins ▸ with a group per plugin: its name, its actions in order, … for one that asks first", async () => {
    const menu = dropdown({ target: { repo: "o/r", number: 7 } });
    expect(entries(menu)).toEqual(["Copy link", "Plugins"]);
    expect(entries(await openPlugins(menu))).toEqual(["[Test Watcher]", "Run Tests Now", "Stop Watching…", "—", "[GitHub Actions]", "Rerun Failed Jobs"]);
  });

  it("is not there at all while no plugin offers an action", () => {
    const menu = dropdown({ target: { thread: "s-none" } });
    expect(entries(menu)).toEqual(["Copy link"]);
    expect(menu.querySelector("[data-plugins-menu]")).toBeNull();
  });

  it("a pick runs it for the target with plugin.menu.run", async () => {
    await openPlugins(dropdown({ target: { repo: "o/r", number: 7 } }));
    fireEvent.click(screen.getByText("Stop Watching…"));
    expect(invoke).toHaveBeenCalledWith("plugin.menu.run", { command: "plugin.tw.stop", repo: "o/r", number: 7 });
  });

  it("onRun gets what runs it, and the page decides when", async () => {
    const onRun = vi.fn<(run: () => Promise<unknown>, command: { name: string }) => void>();
    await openPlugins(dropdown({ target: { repo: "o/r", number: 7 }, onRun }));
    fireEvent.click(screen.getByText("Run Tests Now"));
    expect(invoke).not.toHaveBeenCalled();
    const [run, command] = onRun.mock.calls[0] ?? [];
    expect(command?.name).toBe("plugin.tw.run");
    await expect(run?.()).resolves.toEqual({ ok: true, data: null, message: "Hello, o/r#7!" });
    expect(invoke).toHaveBeenCalledWith("plugin.menu.run", { command: "plugin.tw.run", repo: "o/r", number: 7 });
  });

  it("its own label, and items that cannot be picked while disabled", async () => {
    const menu = dropdown({ target: { repo: "o/r", number: 7 }, children: "More", disabled: true });
    expect(entries(menu)).toEqual(["Copy link", "More"]);
    const sub = await openPlugins(menu);
    expect([...sub.querySelectorAll('[role="menuitem"]')].every((e) => e.hasAttribute("data-disabled"))).toBe(true);
  });

  it("goes in a ContextMenu as well", () => {
    render(
      <ContextMenu>
        <ContextMenuTrigger data-testid="area">area</ContextMenuTrigger>
        <ContextMenuContent data-testid="menu">
          <PluginsMenu target={{ repo: "o/r", number: 7 }} menu="context" />
        </ContextMenuContent>
      </ContextMenu>,
    );
    fireEvent.contextMenu(screen.getByTestId("area"));
    expect(entries(screen.getByTestId("menu"))).toEqual(["Plugins"]);
  });
});
