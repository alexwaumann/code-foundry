import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { McpServerView, McpStatusView } from "@/api/mcp";
import type { ThreadView } from "@/api/threads";

const notify = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notify", () => ({ notify, notifyProgress: vi.fn(), dismissNotice: vi.fn() }));
const commands = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("@/stores/commands", async (orig) => ({ ...(await orig<typeof import("@/stores/commands")>()), runCommandForResult: commands.run }));
const api = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/api/mcp", async (orig) => ({ ...(await orig<typeof import("@/api/mcp")>()), getMcpStatus: api.get }));
vi.mock("@/api/layout", async (orig) => (await import("@/test/fakeLayout")).fakeLayoutApi(await orig()));

const { ShellPanes } = await import("@/test/shellPanes");
const { layoutTabs } = await import("@/test/layoutTabs");
const { layoutSettled, resetFakeLayout, threadSeed } = await import("@/test/fakeLayout");
const { McpGroup } = await import("@/components/threadinfo/McpGroup");
const { useProjectsStore } = await import("@/stores/projects");
const { useThreadsStore } = await import("@/stores/threads");
const { useThreadStore } = await import("@/stores/thread");
const { useUiStore } = await import("@/stores/ui");
const { setMcpTab, useMcpTabsStore } = await import("@/stores/mcpTabs");
const { useViewsStore } = await import("@/stores/views");
const { openMcpSurface } = await import("@/stores/mcpPanel");
const { McpSurface } = await import("@/components/mcp/McpSurface");
const { PanelKeyContext } = await import("@/shell/panelKeyContext");

const thread = (id: string, state = "connected") =>
  ({ id, name: `thread ${id}`, projectId: "web", worktreePath: "/src/web", workspaceId: "", pendingWorktreePath: "", state, status: "idle", linkedPullRequests: [], usage: [], agentRuns: [] }) as unknown as ThreadView;

function server(name: string, o: Partial<McpServerView> = {}): McpServerView {
  return { name, status: "connected", serverName: "", version: "", error: "", scope: "user", source: "user", transport: "stdio", tools: [], ...o };
}

const STATUS: McpStatusView = {
  checkedAtMs: Date.now() - 12_000,
  trigger: "turn",
  server: "",
  servers: [
    server("github", {
      version: "1.12.0",
      tools: [
        { name: "get_pull_request", description: "Get details of a pull request", readOnly: true, destructive: false, openWorld: false },
        { name: "merge_pull_request", description: "Merge a pull request", readOnly: false, destructive: true, openWorld: true },
      ],
    }),
    server("linear", { status: "needs-auth", transport: "http" }),
    server("playwright", { status: "failed", error: "spawn npx ENOENT", scope: "project" }),
    server("filesystem", { status: "pending", scope: "local" }),
    server("sentry", { status: "disabled", transport: "http" }),
  ],
};

/** The check time beforeEach gives s-r (12 s before the test starts). */
let checkedAtMs = STATUS.checkedAtMs;

function setMcp(id: string, mcp: McpStatusView | null): void {
  useThreadStore.setState((s) => ({ logs: { ...s.logs, [id]: { seq: 1, byId: {}, order: [], pending: [], mcp, commands: [], agents: [] } } }));
}

const cards = () => screen.getAllByTestId("mcp-card");
const card = (name: string) => cards().find((c) => c.getAttribute("data-server") === name) as HTMLElement;
const within = (el: HTMLElement, id: string) => el.querySelector(`[data-testid="${id}"]`);
const tabCounts = () => screen.getAllByTestId("mcp-tab").map((t) => [t.getAttribute("data-bucket"), t.getAttribute("data-state"), t.querySelector('[data-testid="mcp-tab-count"]')?.textContent]);
/** Picks a tab the way a click does (Radix activates on mousedown). */
const pick = (bucket: string) => {
  const t = screen.getAllByTestId("mcp-tab").find((x) => x.getAttribute("data-bucket") === bucket) as HTMLElement;
  fireEvent.mouseDown(t, { button: 0 });
};
/** The kinds of the current space's tabs. */
const kinds = () => layoutTabs().map((t) => t.kind);

/** The window's own open (the thread info card's MCP row): the MCP tab beside the selected thread, once the layout has it. */
async function openMcp(): Promise<void> {
  await act(async () => {
    openMcpSurface();
    await layoutSettled();
  });
}

beforeEach(async () => {
  await resetFakeLayout(threadSeed("s-r"));
  useProjectsStore.setState({ byId: {}, order: [] });
  useThreadsStore.setState({ byId: { "s-r": thread("s-r"), "s-off": thread("s-off", "disconnected") }, order: ["s-r", "s-off"] });
  useViewsStore.setState({ settingsOpen: false });
  useUiStore.setState({ sidebarExpanded: true, sidebarWidth: 260, selection: { kind: "thread", id: "s-r" }, palette: { ...useUiStore.getState().palette, open: false } });
  useThreadStore.setState({ logs: {} });
  useMcpTabsStore.setState({ byKey: {} });
  // Stamped per test with the clock held still (Date only; timers stay real): a check time
  // taken when the module loaded, or a test that runs over a second under load, read "13s ago".
  vi.useFakeTimers({ toFake: ["Date"] });
  checkedAtMs = Date.now() - 12_000;
  setMcp("s-r", { ...STATUS, checkedAtMs });
  api.get.mockResolvedValue(null);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("MCP surface", () => {
  it("opens as a tab linked to the thread, beside it; a page has none", async () => {
    await openMcp();
    expect(layoutTabs().map((t) => [t.kind, t.thread, t.active])).toEqual([
      ["thread", "s-r", true],
      ["mcp", "s-r", true],
    ]);
    // Again: the same tab, nothing new.
    await openMcp();
    expect(kinds()).toEqual(["thread", "mcp"]);
  });

  it("shows the header and the servers in Connected / Failed / Disabled tabs, Connected first", async () => {
    render(<ShellPanes />);
    await openMcp();
    expect(screen.queryByTestId("mcp-count")).toBeNull();
    expect(screen.getByTestId("mcp-checked").textContent).toBe("Checked 12s ago, at the start of the last turn");
    // Connecting counts as connected; needs login as failed.
    expect(tabCounts()).toEqual([
      ["connected", "active", "2"],
      ["failed", "inactive", "2"],
      ["disabled", "inactive", "1"],
    ]);
    const failedCount = screen.getAllByTestId("mcp-tab-count")[1] as HTMLElement;
    expect(failedCount.className).toContain("text-cf-error-text");
    expect(screen.getAllByTestId("mcp-tab-count")[0]?.className).toContain("text-cf-text-muted");
    const shown = () => cards().map((c) => [c.getAttribute("data-server"), c.getAttribute("data-status"), within(c, "mcp-pill")?.textContent]);
    expect(shown()).toEqual([
      ["github", "connected", "Connected"],
      ["filesystem", "pending", "Connecting…"],
    ]);
    expect(within(card("github"), "mcp-meta")?.textContent).toBe("user·stdio·2 tools");
    expect(within(card("github"), "mcp-version")?.textContent).toBe("v1.12.0");
    // Reconnect everywhere but connecting and disabled.
    expect(cards().map((c) => within(c, "mcp-reconnect") !== null)).toEqual([true, false]);
    expect(within(card("github"), "mcp-reconnect")?.className).toContain("border-transparent");
    // Tools only where connected with tools.
    expect(cards().map((c) => within(c, "mcp-tools-toggle") !== null)).toEqual([true, false]);

    pick("failed");
    expect(useMcpTabsStore.getState().byKey["thread:s-r"]).toBe("failed");
    expect(shown()).toEqual([
      ["linear", "needs-auth", "Needs login"],
      ["playwright", "failed", "Failed"],
    ]);
    expect(within(card("playwright"), "mcp-error")?.textContent).toBe("spawn npx ENOENT");
    expect(within(card("linear"), "mcp-login-hint")?.textContent).toBe("Needs login · run claude in a shell and use /mcp, then reconnect");
    // Amber on the ones that need you.
    expect(within(card("playwright"), "mcp-reconnect")?.className).toContain("border-cf-warning/40");
    expect(card("playwright").className).toContain("border-cf-error/35");
    expect(card("linear").className).toContain("border-cf-warning/35");
    expect(cards().map((c) => within(c, "mcp-tools-toggle") !== null)).toEqual([false, false]);

    pick("disabled");
    expect(shown()).toEqual([["sentry", "disabled", "Disabled"]]);
    expect(within(card("sentry"), "mcp-reconnect")).toBeNull();
    expect(within(card("sentry"), "mcp-tools-toggle")).toBeNull();
  });

  it("an empty tab says so; a quiet Failed count is muted", async () => {
    setMcp("s-r", { ...STATUS, checkedAtMs, servers: STATUS.servers.filter((x) => x.name === "github") });
    render(<ShellPanes />);
    await openMcp();
    expect(tabCounts().map((t) => t[2])).toEqual(["1", "0", "0"]);
    expect(screen.getAllByTestId("mcp-tab-count")[1]?.className).toContain("text-cf-text-muted");
    for (const [bucket, line] of [
      ["failed", "No failed servers. Nothing needs a login."],
      ["disabled", "No disabled servers."],
    ] as const) {
      pick(bucket);
      expect(screen.queryAllByTestId("mcp-card")).toHaveLength(0);
      expect(screen.getByTestId("mcp-tab-empty").textContent).toBe(line);
    }
    setMcp("s-r", { ...STATUS, checkedAtMs, servers: STATUS.servers.filter((x) => x.name === "sentry") });
    pick("connected");
    expect(screen.getByTestId("mcp-tab-empty").textContent).toBe("No connected servers.");
  });

  it("no tabs without servers", async () => {
    setMcp("s-r", { ...STATUS, checkedAtMs, servers: [] });
    render(<ShellPanes />);
    await openMcp();
    expect(screen.getByTestId("mcp-none").textContent).toBe("Claude has no MCP servers in this thread.");
    expect(screen.queryByTestId("mcp-tabs")).toBeNull();
  });

  it("expands a server's tools with their hint icons", async () => {
    await openMcp();
    render(<ShellPanes />);
    expect(screen.queryByTestId("mcp-tools")).toBeNull();
    const toggle = within(card("github"), "mcp-tools-toggle") as HTMLElement;
    expect(toggle.textContent).toBe("2 tools");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const tools = screen.getAllByTestId("mcp-tool");
    expect(tools.map((t) => t.getAttribute("data-tool"))).toEqual(["get_pull_request", "merge_pull_request"]);
    const hints = (t: Element) => [...t.querySelectorAll('[data-testid="mcp-hint"]')].map((h) => h.getAttribute("aria-label"));
    expect(hints(tools[0] as Element)).toEqual(["Read-only"]);
    expect(hints(tools[1] as Element)).toEqual(["Writes", "Destructive", "Open-world (reaches outside the server)"]);
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("mcp-tools")).toBeNull();
  });

  it("on a page: it opens nothing", async () => {
    useUiStore.setState({ selection: { kind: "view", name: "projects" } });
    render(<ShellPanes />);
    await act(async () => {
      expect(openMcpSurface()).toBeNull();
      await layoutSettled();
    });
    expect(kinds()).toEqual(["thread"]);
    expect(screen.queryByTestId("mcp-surface")).toBeNull();
  });

  it("the thread info card's MCP row: its menu's Open MCP panel opens the tab", async () => {
    render(
      <>
        <McpGroup threadId="s-r" />
        <ShellPanes />
      </>,
    );
    fireEvent.pointerDown(screen.getByTestId("ti-mcp"), { button: 0 });
    fireEvent.click(await screen.findByTestId("ti-mcp-open-panel"));
    await act(async () => {
      await layoutSettled();
    });
    expect(kinds()).toEqual(["thread", "mcp"]);
    expect(screen.getByTestId("mcp-surface")).toBeTruthy();
  });

  it("Reconnect runs thread.mcp-reconnect; meanwhile the card says Connecting… with a spinner", async () => {
    let finish: (v: unknown) => void = () => undefined;
    commands.run.mockImplementation(() => new Promise((r) => (finish = r)));
    await openMcp();
    setMcpTab("thread:s-r", "failed");
    render(<ShellPanes />);
    fireEvent.click(within(card("playwright"), "mcp-reconnect") as HTMLElement);
    expect(commands.run).toHaveBeenCalledWith("thread.mcp-reconnect", { id: "s-r", server: "playwright" }, expect.objectContaining({ quiet: true }));
    expect(card("playwright").getAttribute("data-status")).toBe("pending");
    expect(within(card("playwright"), "mcp-pill")?.textContent).toBe("Connecting…");
    expect((within(card("playwright"), "mcp-reconnect") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      setMcp("s-r", { ...STATUS, checkedAtMs, trigger: "reconnect", server: "playwright", servers: STATUS.servers.map((s) => (s.name === "playwright" ? { ...s, status: "connected", error: "" } : s)) });
      finish({ message: "reconnected playwright: connected", resultJson: "{}" });
      await Promise.resolve();
    });
    // Connected now: it left the Failed tab for the Connected one.
    expect(cards().map((c) => c.getAttribute("data-server"))).toEqual(["linear"]);
    pick("connected");
    expect(card("playwright").getAttribute("data-status")).toBe("connected");
    expect(screen.getByTestId("mcp-checked").textContent).toBe("Checked 12s ago, after reconnecting playwright");
    expect(notify).not.toHaveBeenCalledWith(expect.objectContaining({ level: "error" }));
  });

  it("toasts Claude's refusal of a reconnect", async () => {
    commands.run.mockResolvedValue({ message: "reconnect linear failed", resultJson: JSON.stringify({ error: "needs a login" }) });
    await openMcp();
    setMcpTab("thread:s-r", "failed");
    render(<ShellPanes />);
    await act(async () => {
      fireEvent.click(within(card("linear"), "mcp-reconnect") as HTMLElement);
      await Promise.resolve();
    });
    expect(notify).toHaveBeenCalledWith({ level: "error", title: "Could not reconnect linear", description: "needs a login" });
  });

  it("refresh runs thread.mcp --refresh", async () => {
    commands.run.mockResolvedValue({ message: "", resultJson: "{}" });
    await openMcp();
    render(<ShellPanes />);
    fireEvent.click(screen.getByTestId("mcp-refresh"));
    expect(commands.run).toHaveBeenCalledWith("thread.mcp", { id: "s-r", refresh: "true" }, expect.objectContaining({ quiet: true }));
  });

  it("asks once for a thread never checked, running or not; the empty state never mentions running", async () => {
    setMcp("s-r", null);
    await openMcp();
    render(<ShellPanes />);
    expect(screen.getByTestId("mcp-empty").textContent).toBe("Checking MCP servers…");
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(api.get).toHaveBeenCalledWith("s-r");
    cleanup();

    await resetFakeLayout(threadSeed("s-off"));
    useUiStore.setState({ selection: { kind: "thread", id: "s-off" } });
    setMcp("s-off", null);
    await openMcp();
    render(<ShellPanes />);
    expect(screen.getByTestId("mcp-empty").textContent).toBe("No MCP status yet. Refresh to check.");
    expect(screen.getByTestId<HTMLButtonElement>("mcp-refresh").disabled).toBe(false);
    // McpStatus without refresh: the cached status, no start.
    expect(api.get).toHaveBeenCalledTimes(2);
    expect(api.get).toHaveBeenLastCalledWith("s-off");
  });

  it("a stopped thread keeps its last status, with Refresh and Reconnect enabled (the daemon starts Claude for them)", async () => {
    commands.run.mockResolvedValue({ message: "", resultJson: "{}" });
    await resetFakeLayout(threadSeed("s-off"));
    useUiStore.setState({ selection: { kind: "thread", id: "s-off" } });
    setMcp("s-off", STATUS);
    await openMcp();
    setMcpTab("thread:s-off", "failed");
    render(<ShellPanes />);
    expect(screen.getByTestId<HTMLButtonElement>("mcp-refresh").disabled).toBe(false);
    const reconnect = within(card("linear"), "mcp-reconnect") as HTMLButtonElement;
    expect(reconnect.disabled).toBe(false);
    fireEvent.click(reconnect);
    expect(commands.run).toHaveBeenCalledWith("thread.mcp-reconnect", { id: "s-off", server: "linear" }, expect.objectContaining({ quiet: true }));
    fireEvent.click(screen.getByTestId("mcp-refresh"));
    expect(commands.run).toHaveBeenCalledWith("thread.mcp", { id: "s-off", refresh: "true" }, expect.objectContaining({ quiet: true }));
  });

  it("a linked tab shows its own thread whatever the selection; an unlinked one follows the selection", () => {
    commands.run.mockResolvedValue({ message: "", resultJson: "{}" });
    setMcp("s-off", { ...STATUS, servers: [server("other")] });
    const linked = render(
      <PanelKeyContext value="thread:s-r">
        <McpSurface />
      </PanelKeyContext>,
    );
    const shows = () => [screen.getByTestId("mcp-surface").getAttribute("data-thread"), cards().map((c) => c.getAttribute("data-server"))];
    expect(shows()).toEqual(["s-r", ["github", "filesystem"]]);
    act(() => {
      useUiStore.setState({ selection: { kind: "view", name: "projects" } });
    });
    expect(shows()).toEqual(["s-r", ["github", "filesystem"]]);
    act(() => {
      useUiStore.setState({ selection: { kind: "thread", id: "s-off" } });
    });
    expect(shows()).toEqual(["s-r", ["github", "filesystem"]]);
    fireEvent.click(screen.getByTestId("mcp-refresh"));
    expect(commands.run).toHaveBeenCalledWith("thread.mcp", { id: "s-r", refresh: "true" }, expect.objectContaining({ quiet: true }));
    linked.unmount();

    render(<McpSurface />);
    expect(shows()).toEqual(["s-off", ["other"]]);
    act(() => {
      useUiStore.setState({ selection: { kind: "view", name: "projects" } });
    });
    expect(screen.getByTestId("mcp-missing")).toBeTruthy();
  });
});

describe("MCP surface staleness", () => {
  const header = () => screen.getByTestId("mcp-header");
  const pills = () => cards().map((c) => within(c, "mcp-pill") as HTMLElement);
  async function open(id: string): Promise<void> {
    await resetFakeLayout(threadSeed(id));
    useUiStore.setState({ selection: { kind: "thread", id } });
    await openMcp();
    render(<ShellPanes />);
  }
  function expectStale(on: boolean): void {
    expect(header().getAttribute("data-stale")).toBe(on ? "true" : null);
    expect(screen.getByTestId("mcp-checked-line").className.includes("text-cf-warning-text")).toBe(on);
    for (const p of pills()) {
      expect(p.getAttribute("data-stale")).toBe(on ? "true" : null);
      expect(p.className.includes("border-dashed")).toBe(on);
    }
    // Stale, Refresh is the labelled primary button; else the quiet icon button.
    const refresh = screen.getByTestId("mcp-refresh");
    expect(refresh.hasAttribute("data-cta")).toBe(on);
    expect(refresh.className.includes("bg-primary")).toBe(on);
    expect(refresh.textContent).toBe(on ? "Refresh" : "");
  }

  it.each<[string, string, number, boolean, string]>([
    ["running, checked 12s ago: current", "s-r", 12_000, false, "Checked 12s ago, at the start of the last turn"],
    ["running, checked 12m ago: stale", "s-r", 12 * 60_000, true, "Last check 12m ago · may be out of date"],
    ["Claude not running, checked 12s ago: stale", "s-off", 12_000, true, "Last check 12s ago · may be out of date"],
  ])("%s", async (_name, id, ago, stale, line) => {
    setMcp(id, { ...STATUS, checkedAtMs: Date.now() - ago });
    await open(id);
    expect(screen.getByTestId("mcp-checked").textContent).toBe(line);
    expectStale(stale);
  });

  it("goes stale on its own once the check turns 10 min old, and when Claude stops", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      setMcp("s-r", { ...STATUS, checkedAtMs: Date.now() - 9 * 60_000 - 50_000 });
      await open("s-r");
      expectStale(false);
      act(() => {
        vi.advanceTimersByTime(15_000);
      });
      expectStale(true);
      expect(screen.getByTestId("mcp-checked").textContent).toBe("Last check 10m ago · may be out of date");
      // A fresh check: current again; then Claude stops: stale at once.
      act(() => {
        setMcp("s-r", { ...STATUS, checkedAtMs: Date.now() });
      });
      expectStale(false);
      act(() => {
        useThreadsStore.setState((s) => ({ byId: { ...s.byId, "s-r": thread("s-r", "disconnected") } }));
      });
      expectStale(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("not stale while a refresh is in flight: the icon button spins", async () => {
    let finish: (v: unknown) => void = () => undefined;
    commands.run.mockReturnValue(new Promise((r) => (finish = r)));
    setMcp("s-off", STATUS);
    await open("s-off");
    expectStale(true);
    fireEvent.click(screen.getByTestId("mcp-refresh"));
    expectStale(false);
    expect(screen.getByTestId<HTMLButtonElement>("mcp-refresh").disabled).toBe(true);
    expect(screen.getByTestId("mcp-refresh").querySelector(".animate-spin")).not.toBeNull();
    await act(async () => {
      finish({ message: "", resultJson: "{}" });
      await Promise.resolve();
    });
    // The answer did not bring a new check (the mock store keeps the old one): stale again.
    expectStale(true);
  });
});
