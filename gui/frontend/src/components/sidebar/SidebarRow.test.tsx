import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { PullRequestDetailView, PullRequestView } from "@/api/gh";
import type { ThreadView } from "@/api/threads";

const renameThread = vi.hoisted(() => vi.fn<(id: string, name: string) => Promise<boolean>>(() => Promise.resolve(true)));
const archiveThread = vi.hoisted(() => vi.fn<(id: string, archived: boolean) => Promise<boolean>>(() => Promise.resolve(true)));
const snoozeThread = vi.hoisted(() => vi.fn<(id: string, untilMs: number | null) => Promise<boolean>>(() => Promise.resolve(true)));
const clearSnoozeEnded = vi.hoisted(() => vi.fn<(id: string) => Promise<boolean>>(() => Promise.resolve(true)));
vi.mock("@/stores/threadActions", async (orig) => ({ ...(await orig<typeof import("@/stores/threadActions")>()), renameThread, archiveThread, snoozeThread, clearSnoozeEnded }));
const openPr = vi.hoisted(() => vi.fn<(ref: { slug: string; number: number }, target?: string, opts?: { focus?: boolean }) => boolean>(() => true));
vi.mock("@/stores/prPanel", async (orig) => ({ ...(await orig<typeof import("@/stores/prPanel")>()), openPullRequestInPanel: openPr }));
const showThreadInfo = vi.hoisted(() => vi.fn<(threadId: string, focus?: boolean) => void>());
vi.mock("@/stores/threadInfoOverlay", async (orig) => ({ ...(await orig<typeof import("@/stores/threadInfoOverlay")>()), showThreadInfo }));
import { TooltipProvider } from "@/components/ui/tooltip";
import { DASHBOARD_KEY, dashboardResource, pullRequestDetailResource, pullRequestKey } from "@/stores/gh";
import { useProjectsStore } from "@/stores/projects";
import { useThreadsStore } from "@/stores/threads";
import { useUiStore } from "@/stores/ui";
import { dashboardView } from "@/test/pullRequests";
import { useWorkspacesStore } from "@/stores/workspaces";
import { SidebarRow } from "./SidebarRow";

const thread = (o: Partial<ThreadView>) =>
  ({ id: "s-1", name: "t", projectId: "cf", worktreePath: "/src/cf", workspaceId: "", projectIds: ["cf"], branch: "", createdWorktree: false, pendingWorktreePath: "", state: "connected", status: "idle", statusReason: "", statusChangedAtMs: null, lastActivityAtMs: null, agentsRunning: 0, backgroundAgentsRunning: 0, backgroundShellsRunning: 0, linkedPullRequests: [], pinned: false, ...o }) as ThreadView;

beforeEach(() => {
  useProjectsStore.setState({
    byId: {
      cf: { id: "cf", name: "code-foundry", git: true, githubSlug: "", remotes: [], worktrees: [{ path: "/src/cf", branch: "main", head: "a", isMain: true }] },
      notes: { id: "notes", name: "writing", git: false, githubSlug: "", remotes: [], worktrees: [{ path: "/src/notes", branch: "", head: "", isMain: true }] },
    } as never,
    order: ["cf", "notes"],
  });
});

afterEach(cleanup);

function renderRow(o: Partial<ThreadView>): HTMLElement {
  useThreadsStore.setState({ byId: { "s-1": thread(o) }, order: ["s-1"] });
  render(
    <TooltipProvider>
      <SidebarRow row={{ key: "s:s-1", kind: "thread", section: "idle", threadId: "s-1" }} selected={false} cursor={false} onActivate={() => undefined} />
    </TooltipProvider>,
  );
  return screen.getByTestId("thread-body");
}

const NOW = Date.now();
const MIN = 60_000;
const line3 = () => screen.getByTestId("row-line-3");
/** Text as it reads at rest: the hover actions' "Archive" is in the DOM but hidden. */
const atRest = (el: HTMLElement) => el.textContent.replace(screen.getByTestId("row-actions").textContent, "");
/** How many row cards are open, under fake timers: Radix opens one on a timer even at delay 0. */
const cardOpen = () => {
  act(() => {
    vi.advanceTimersByTime(50);
  });
  return screen.queryAllByTestId("thread-tooltip").filter((e) => e.getAttribute("data-state") !== "closed").length;
};

describe("SidebarRow title first", () => {
  it.each<[string, Partial<ThreadView>, string, string, string, string]>([
    ["permission", { status: "attention", statusReason: "permission: Bash zig build test" }, "input", "lucide-shield-question-mark", "Permission", "text-cf-warning-text"],
    ["question", { status: "attention", statusReason: "question: Which one?" }, "question", "lucide-circle-question-mark", "Question", "text-cf-warning-text"],
    ["plan", { status: "attention", statusReason: "plan: Claude has written up a plan" }, "plan", "lucide-clipboard-check", "Plan", "text-cf-warning-text"],
    ["error", { status: "attention", statusReason: "error: model_not_found" }, "error", "lucide-circle-alert", "Error", "text-cf-error-text"],
    ["interrupted", { state: "disconnected", status: "error", statusReason: "interrupted", statusChangedAtMs: NOW - MIN }, "interrupted", "lucide-unplug", "Interrupted", "text-cf-error-text"],
    ["crashed", { state: "disconnected", status: "error", statusReason: "crashed", statusChangedAtMs: NOW - MIN }, "crashed", "lucide-triangle-alert", "Crashed", "text-cf-error-text"],
    ["transcript deleted", { state: "disconnected", transcriptMissing: true }, "transcriptDeleted", "lucide-circle-alert", "Error", "text-cf-error-text"],
    ["done", { status: "attention", statusReason: "finished", statusChangedAtMs: NOW - 12 * MIN }, "finished", "lucide-circle-check", "Done", "text-cf-success-text"],
    ["working", { status: "busy", statusChangedAtMs: NOW - 4 * MIN }, "working", "lucide-circle-dashed", "Working", "text-cf-info-text"],
    ["waiting", { status: "idle", statusReason: "waiting on 2 child threads", statusChangedAtMs: NOW - 5 * MIN }, "waiting", "lucide-circle-dashed", "Waiting", "text-cf-sidebar-muted-foreground"],
  ])("%s: its icon in its tone, the word for screen readers", (_name, o, kind, icon, word, tone) => {
    renderRow(o);
    expect(screen.getByTestId("thread-body").getAttribute("data-status-line")).toBe(kind);
    const status = screen.getByTestId("row-status");
    expect(status.getAttribute("data-kind")).toBe(kind);
    expect(status.className.split(" ")).toEqual(expect.arrayContaining([tone, "font-medium"]));
    expect(screen.getByTestId("row-status-icon").getAttribute("class")).toContain(icon);
    expect(screen.getByTestId("row-status-icon").getAttribute("class")).toContain("size-3.5");
    // Working and waiting turn (components/status/StatusCircle); every other status stands still.
    expect(screen.getByTestId("row-status-icon").getAttribute("data-status-circle")).toBe(kind === "working" || kind === "waiting" ? kind : null);
    expect(screen.getByTestId("row-status-word").textContent).toBe(word);
    expect(screen.getByTestId("row-status-word").className).toContain("sr-only");
  });

  it.each<[string, Partial<ThreadView>, string]>([
    ["working: the icon, then the time since the status changed", { status: "busy", statusChangedAtMs: NOW - (60 + 4) * MIN }, "Working1h 4m"],
    ["waiting: the same", { status: "idle", statusReason: "waiting on 1 child thread", statusChangedAtMs: NOW - 5 * MIN }, "Waiting5m"],
    ["under a minute: seconds", { status: "busy", statusChangedAtMs: NOW - 4_000 }, "Working4s"],
  ])("%s", (_name, o, text) => {
    // The clock held at NOW: under load a real second passes between loading the file and
    // rendering, and the seconds case read "5s".
    vi.useFakeTimers({ now: NOW });
    try {
      renderRow(o);
      expect(screen.getByTestId("row-status").textContent).toBe(text);
      // Same tone as the word: the time inherits the status span's colour.
      expect(screen.getByTestId("row-time").className).not.toContain("text-cf-sidebar-muted-foreground");
    } finally {
      vi.useRealTimers();
    }
  });

  it.each<[string, Partial<ThreadView>]>([
    ["question", { status: "attention", statusReason: "question: Which one?", statusChangedAtMs: NOW - 6 * MIN }],
    ["done", { status: "attention", statusReason: "finished", statusChangedAtMs: NOW - 6 * MIN }],
    ["interrupted", { state: "disconnected", status: "error", statusReason: "interrupted", statusChangedAtMs: NOW - 6 * MIN }],
  ])("%s: no time on the row", (_name, o) => {
    renderRow(o);
    expect(screen.queryByTestId("row-time")).toBeNull();
  });

  it("the working time ticks every second under a minute on the shared clock", () => {
    vi.useFakeTimers();
    try {
      renderRow({ status: "busy", statusChangedAtMs: Date.now() - 4_000 });
      expect(screen.getByTestId("row-time").textContent).toBe("4s");
      act(() => {
        vi.advanceTimersByTime(3_000);
      });
      expect(screen.getByTestId("row-time").textContent).toBe("7s");
      act(() => {
        vi.advanceTimersByTime(60_000);
      });
      expect(screen.getByTestId("row-time").textContent).toBe("1m");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("SidebarRow line 2: the project", () => {
  it.each<[string, Record<string, unknown>, string]>([
    ["a GitHub repository: the GitHub mark", { githubSlug: "o/cf", remotes: [{ name: "origin", url: "https://github.com/o/cf.git" }] }, "github"],
    ["a git repository without GitHub: the git folder", {}, "git"],
  ])("%s", (_name, over, kind) => {
    useProjectsStore.setState((st) => ({ byId: { ...st.byId, cf: { ...(st.byId.cf as object), ...over } } }) as never);
    renderRow({});
    expect(screen.getByTestId("row-place-icon").getAttribute("data-project-kind")).toBe(kind);
  });
});

describe("SidebarRow line 3: the branch", () => {
  it.each<[string, Partial<ThreadView>]>([
    ["idle", {}],
    ["done", { status: "attention", statusReason: "finished" }],
    ["working on a tool", { status: "busy", busyTool: "Bash make check" }],
    ["compacting", { status: "busy", statusReason: "compacting" }],
    ["a question", { status: "attention", statusReason: "question: Which one?" }],
    ["a permission", { status: "attention", statusReason: "permission: Bash zig build" }],
    ["a plan", { status: "attention", statusReason: "plan: Claude has written up a plan" }],
    ["interrupted", { state: "disconnected", status: "error", statusReason: "interrupted" }],
    ["waiting on child threads", { status: "idle", statusReason: "waiting on 2 child threads" }],
    ["waiting on a wake", { status: "idle", statusReason: "waiting" }],
  ])("%s: the branch glyph and the branch in mono, never what it does or needs", (_name, o) => {
    renderRow(o);
    expect(screen.getByTestId("row-branch").textContent).toBe("main");
    expect(screen.getByTestId("row-branch").className).toContain("font-mono");
    expect(screen.getByTestId("row-branch-icon").getAttribute("class")).toContain("lucide-git-branch");
    expect(atRest(line3())).toBe("main");
  });

  it("the bot badge counts background subagents and live child threads as one number", () => {
    const kid = (id: string, o: Partial<ThreadView>) => thread({ id, name: id, createdBy: "s-1", archivedAtMs: null, snoozedUntilMs: null, ...o });
    useThreadsStore.setState({
      byId: {
        "s-1": thread({ status: "idle", statusReason: "waiting on 2 child threads and 1 subagent", backgroundAgentsRunning: 1, archivedAtMs: null, snoozedUntilMs: null }),
        k1: kid("k1", { status: "busy" }),
        k2: kid("k2", { status: "idle", statusReason: "waiting on 1 child thread" }),
        k3: kid("k3", { status: "attention", statusReason: "finished" }),
      },
      order: ["s-1", "k1", "k2", "k3"],
    });
    render(
      <TooltipProvider>
        <SidebarRow row={{ key: "s:s-1", kind: "thread", section: "working", threadId: "s-1" }} selected={false} cursor={false} onActivate={() => undefined} />
      </TooltipProvider>,
    );
    const a = screen.getByTestId("row-bg-agents");
    expect(a.textContent).toBe("3");
    expect(a.getAttribute("aria-label")).toBe("3 subagents");
    expect(screen.getByTestId("row-branch").textContent).toBe("main");
    // The last live child settles: the badge follows.
    act(() => {
      useThreadsStore.setState((s) => ({ byId: { ...s.byId, k1: kid("k1", { status: "attention", statusReason: "finished" }), k2: kid("k2", { status: "attention", statusReason: "finished" }) } }));
    });
    expect(screen.getByTestId("row-bg-agents").textContent).toBe("1");
    expect(screen.getByTestId("row-bg-agents").getAttribute("aria-label")).toBe("1 subagent");
  });
});

describe("SidebarRow hover actions", () => {
  it("tab stops only on the cursor's row", () => {
    renderRow({});
    expect(screen.getByTestId("row-archive").tabIndex).toBe(-1);
    cleanup();
    useThreadsStore.setState({ byId: { "s-1": thread({}) }, order: ["s-1"] });
    render(
      <TooltipProvider>
        <SidebarRow row={{ key: "s:s-1", kind: "thread", section: "idle", threadId: "s-1" }} selected={false} cursor onActivate={() => undefined} />
      </TooltipProvider>,
    );
    expect(screen.getByTestId("row-archive").tabIndex).toBe(0);
    expect(screen.getByTestId("row-snooze").tabIndex).toBe(0);
  });

  it.each(["row-snooze", "row-archive"])("%s: no tooltip of its own, and the row's card stays open over it", (id) => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    renderRow({});
    const b = screen.getByTestId(id);
    expect(b.hasAttribute("data-tip")).toBe(false);
    fireEvent.pointerMove(screen.getByTestId("thread-name"), { pointerType: "mouse" });
    expect(cardOpen()).toBe(1);
    fireEvent.pointerOver(b, { pointerType: "mouse" });
    fireEvent.pointerMove(b, { pointerType: "mouse" });
    expect(cardOpen()).toBe(1);
    fireEvent.focus(b);
    expect(screen.queryByTestId(`${id}-tip`)).toBeNull();
  });

  it("Clear clears at once and does not select the row; a tab stop only on the cursor's row", () => {
    clearSnoozeEnded.mockClear();
    archiveThread.mockClear();
    const onActivate = vi.fn();
    useThreadsStore.setState({ byId: { "s-1": thread({ state: "disconnected", status: "attention", statusReason: "snooze ended" }) }, order: ["s-1"] });
    render(
      <TooltipProvider>
        <SidebarRow row={{ key: "s:s-1", kind: "thread", section: "idle", threadId: "s-1" }} selected={false} cursor onActivate={onActivate} />
      </TooltipProvider>,
    );
    const clear = screen.getByTestId("row-clear");
    expect(clear.tabIndex).toBe(0);
    fireEvent.click(clear);
    expect(clearSnoozeEnded).toHaveBeenCalledWith("s-1", { inView: true });
    expect(archiveThread).not.toHaveBeenCalled();
    expect(onActivate).not.toHaveBeenCalled();
  });

  it("Archive archives at once and does not select the row", () => {
    archiveThread.mockClear();
    const onActivate = vi.fn();
    useThreadsStore.setState({ byId: { "s-1": thread({}) }, order: ["s-1"] });
    render(
      <TooltipProvider>
        <SidebarRow row={{ key: "s:s-1", kind: "thread", section: "idle", threadId: "s-1" }} selected={false} cursor={false} onActivate={onActivate} />
      </TooltipProvider>,
    );
    fireEvent.click(screen.getByTestId("row-archive"));
    expect(archiveThread).toHaveBeenCalledWith("s-1", true, { inView: true });
    expect(onActivate).not.toHaveBeenCalled();
  });

  it("Snooze opens the preset menu without selecting the row; a preset snoozes", () => {
    snoozeThread.mockClear();
    const onActivate = vi.fn();
    useThreadsStore.setState({ byId: { "s-1": thread({}) }, order: ["s-1"] });
    render(
      <TooltipProvider>
        <SidebarRow row={{ key: "s:s-1", kind: "thread", section: "idle", threadId: "s-1" }} selected={false} cursor={false} onActivate={onActivate} />
      </TooltipProvider>,
    );
    const trigger = screen.getByTestId("row-snooze");
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
    fireEvent.click(trigger);
    expect(onActivate).not.toHaveBeenCalled();
    const presets = screen.getAllByTestId("snooze-preset");
    expect(presets.map((p) => p.getAttribute("data-preset"))).toEqual(["1h", "3h", "tomorrow", "next-week"]);
    expect(screen.getByTestId("row-actions").getAttribute("data-shown")).toBe("true");
    fireEvent.click(presets[0] as HTMLElement);
    // The row leaves for Snoozed: no success toast.
    expect(snoozeThread).toHaveBeenCalledWith("s-1", expect.any(Number), { inView: true });
    expect(onActivate).not.toHaveBeenCalled();
  });

  it("the snooze menu never opens the row's card: not moving over it, nor focus coming back as it closes", () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    useThreadsStore.setState({ byId: { "s-1": thread({}) }, order: ["s-1"] });
    render(
      <TooltipProvider>
        <SidebarRow row={{ key: "s:s-1", kind: "thread", section: "idle", threadId: "s-1" }} selected={false} cursor={false} onActivate={() => undefined} />
      </TooltipProvider>,
    );
    const trigger = screen.getByTestId("row-snooze");
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
    fireEvent.pointerUp(document, { pointerType: "mouse" });
    fireEvent.click(trigger);
    const menu = screen.getByTestId("row-snooze-menu");
    const preset = screen.getAllByTestId("snooze-preset")[0] as HTMLElement;
    // Off the snooze button into the menu, then along it: React bubbles both to the row.
    fireEvent.pointerOver(menu, { pointerType: "mouse", relatedTarget: trigger });
    fireEvent.pointerMove(preset, { pointerType: "mouse" });
    expect(cardOpen()).toBe(0);
    // Escape closes the menu and hands focus back to the snooze button.
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByTestId("row-snooze-menu")).toBeNull();
    expect(cardOpen()).toBe(0);
    // A move over the row itself still opens it.
    fireEvent.pointerMove(screen.getByTestId("thread-name"), { pointerType: "mouse" });
    expect(cardOpen()).toBe(1);
  });

  it("a click on Snooze shuts an open card, though the menu's trigger prevents the press, and it stays shut", () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    renderRow({});
    const trigger = screen.getByTestId("row-snooze");
    fireEvent.pointerMove(trigger, { pointerType: "mouse" });
    expect(cardOpen()).toBe(1);
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
    fireEvent.pointerUp(document, { pointerType: "mouse" });
    fireEvent.click(trigger);
    expect(screen.getByTestId("row-snooze-menu")).toBeTruthy();
    expect(cardOpen()).toBe(0);
    fireEvent.pointerMove(trigger, { pointerType: "mouse" });
    expect(cardOpen()).toBe(0);
  });
});

describe("SidebarRow provisional name", () => {
  it.each([
    ["provisional: the name, muted and italic", { name: "fix the login redirect", nameProvisional: true }, "fix the login redirect", true, true],
    ["the utility model's title: plain", { name: "Fix the login redirect", nameProvisional: false }, "Fix the login redirect", false, false],
    ["unnamed: the id, muted, not italic", { name: "", nameProvisional: false }, "s-1", true, false],
    ["being regenerated: the name, muted and italic", { name: "Fix the login redirect", nameProvisional: false, naming: true }, "Fix the login redirect", true, true],
  ])("%s", (_name, o, text, muted, italic) => {
    renderRow(o);
    const el = screen.getByTestId("thread-name");
    expect(el.textContent).toBe(text);
    expect(el.className.includes("text-cf-sidebar-muted-foreground")).toBe(muted);
    expect(el.className.includes("italic")).toBe(italic);
    expect(el.getAttribute("data-provisional")).toBe(italic ? "true" : null);
    // One role above the row's text-body-sm, medium; a named thread keeps the row's colour.
    const cls = el.className.split(" ");
    expect(cls).toContain("text-body");
    expect(cls).toContain("font-medium");
    expect(cls).not.toContain("text-body-sm");
    expect(cls.includes("text-inherit")).toBe(!muted);
  });
});

describe("SidebarRow rename field", () => {
  function openRename(o: Partial<ThreadView>): HTMLInputElement {
    renameThread.mockClear();
    useUiStore.setState({ renamingThreadId: "s-1" });
    renderRow(o);
    return screen.getByTestId<HTMLInputElement>("rename-input");
  }

  it("the utility model's title landing while it is open: an untouched commit keeps the title", () => {
    const input = openRename({ name: "fix the login redirect", nameProvisional: true });
    act(() => {
      useThreadsStore.setState({ byId: { "s-1": thread({ name: "Fix login redirect loop", nameProvisional: false }) } });
    });
    fireEvent.blur(input);
    expect(renameThread).not.toHaveBeenCalled();
  });

  it("an edit commits", () => {
    const input = openRename({ name: "fix the login redirect", nameProvisional: true });
    fireEvent.change(input, { target: { value: "Login loop" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(renameThread).toHaveBeenCalledWith("s-1", "Login loop");
  });

  it.each(["Escape", "Enter"])("%s gives focus back to what had it when the rename began", (key) => {
    const list = document.createElement("div");
    list.tabIndex = 0;
    document.body.append(list);
    onTestFinished(() => {
      list.remove();
    });
    list.focus();
    renderRow({ name: "Login loop" });
    act(() => {
      useUiStore.setState({ renamingThreadId: "s-1" });
    });
    const input = screen.getByTestId("rename-input");
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(input, { key });
    expect(screen.queryByTestId("rename-input")).toBeNull();
    expect(document.activeElement).toBe(list);
  });

  it("caps the name at the daemon's 200 characters", () => {
    expect(openRename({ name: "Login loop" }).maxLength).toBe(200);
  });

  describe("a field that goes away mid-rename (docs/notes/rename-flow.md)", () => {
    const flush = () => act(() => new Promise<void>((r) => {
          queueMicrotask(r);
        }));

    it("its row left the list (a status change into a collapsed Working): the typed text commits and the rename ends", async () => {
      useUiStore.setState({ workingCollapsed: true });
      onTestFinished(() => {
        useUiStore.setState({ workingCollapsed: false });
      });
      const input = openRename({ name: "Login loop" });
      fireEvent.change(input, { target: { value: "Login redirect loop" } });
      useThreadsStore.setState({ byId: { "s-1": thread({ name: "Login loop", status: "busy", statusReason: "working" }) } });
      cleanup();
      await flush();
      expect(useUiStore.getState().renamingThreadId).toBeNull();
      expect(renameThread).toHaveBeenCalledWith("s-1", "Login redirect loop");
    });

    it("the thread was removed: nothing commits and the rename ends", async () => {
      const input = openRename({ name: "Login loop" });
      fireEvent.change(input, { target: { value: "Login redirect loop" } });
      useThreadsStore.setState({ byId: {}, order: [] });
      cleanup();
      await flush();
      expect(useUiStore.getState().renamingThreadId).toBeNull();
      expect(renameThread).not.toHaveBeenCalled();
    });

    it("its row is still listed (drawn again once measured): the rename goes on, and the next field resumes it", async () => {
      const list = document.createElement("div");
      list.tabIndex = 0;
      document.body.append(list);
      onTestFinished(() => {
        list.remove();
      });
      list.focus();
      renderRow({ name: "fix the login redirect", nameProvisional: true });
      act(() => {
        useUiStore.setState({ renamingThreadId: "s-1" });
      });
      fireEvent.change(screen.getByTestId("rename-input"), { target: { value: "Login" } });
      cleanup();
      await flush();
      expect(useUiStore.getState().renamingThreadId).toBe("s-1");
      // The naming model's title lands meanwhile: an untouched commit would still not overwrite it.
      renderRow({ name: "Fix login redirect loop", nameProvisional: false });
      const input = screen.getByTestId<HTMLInputElement>("rename-input");
      expect(input.value).toBe("Login");
      expect(document.activeElement).toBe(input);
      fireEvent.keyDown(input, { key: "Escape" });
      expect(renameThread).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(list);
    });

    it("resumed untouched, it shows the name as it is now, and a blur commits nothing", async () => {
      openRename({ name: "fix the login redirect", nameProvisional: true });
      cleanup();
      await flush();
      renderRow({ name: "Fix login redirect loop", nameProvisional: false });
      const input = screen.getByTestId<HTMLInputElement>("rename-input");
      expect(input.value).toBe("Fix login redirect loop");
      fireEvent.blur(input);
      expect(renameThread).not.toHaveBeenCalled();
    });
  });
});

describe("SidebarRow quiet content", () => {
  function renderIn(section: "archived" | "snoozed" | "idle", renaming = false): HTMLElement {
    useThreadsStore.setState({ byId: { "s-1": thread({ name: "Later work", archivedAtMs: Date.now(), snoozedUntilMs: Date.now() + MIN }) }, order: ["s-1"] });
    useUiStore.setState({ renamingThreadId: renaming ? "s-1" : null });
    onTestFinished(() => {
      useUiStore.setState({ renamingThreadId: null });
    });
    render(
      <TooltipProvider>
        <SidebarRow row={{ key: "s:s-1", kind: "thread", section, threadId: "s-1" }} selected={false} cursor={false} onActivate={() => undefined} />
      </TooltipProvider>,
    );
    return screen.getByTestId("thread-body");
  }

  it.each<["archived" | "snoozed" | "idle", boolean, boolean]>([
    ["archived", false, true],
    ["snoozed", false, true],
    ["archived", true, false],
    ["snoozed", true, false],
    ["idle", false, false],
  ])("a %s row, renaming %s: dimmed %s, and never the row's own box", (section, renaming, dimmed) => {
    const body = renderIn(section, renaming);
    expect(body.className.split(" ").includes("opacity-60")).toBe(dimmed);
    expect(screen.getByRole("option").className).not.toContain("opacity-60");
  });
});

describe("SidebarRow snoozed", () => {
  function renderSnoozed(o: Partial<ThreadView>): HTMLElement {
    useThreadsStore.setState({ byId: { "s-1": thread({ state: "disconnected", status: "attention", statusReason: "finished", ...o }) }, order: ["s-1"] });
    render(
      <TooltipProvider>
        <SidebarRow row={{ key: "s:s-1", kind: "thread", section: "snoozed", threadId: "s-1" }} selected={false} cursor={false} onActivate={() => undefined} />
      </TooltipProvider>,
    );
    return screen.getByRole("option");
  }

  it.each([
    [45 * 60_000 + 30_000, "45m"],
    [2 * 3_600_000 + 50 * 60_000, "2h"],
    [18 * 3_600_000 + 5 * 60_000, "18h"],
    [4 * 86_400_000 + 3_600_000, "4d"],
    [20_000, "<1m"],
  ])("one line: the name and the time left (%i ms → %s), no status line, not dimmed", (left, want) => {
    const row = renderSnoozed({ name: "Later work", snoozedUntilMs: Date.now() + left });
    expect(row.textContent).toBe(`Later work${want}`);
    expect(row.getAttribute("data-section")).toBe("snoozed");
    expect(screen.queryByTestId("row-line-1")).toBeNull();
    expect(screen.queryByTestId("row-actions")).toBeNull();
    expect(screen.getByTestId("row-snooze-left").className).toContain("tabular-nums");
    expect(screen.getByTestId("row-snooze-left").className).toContain("text-caption-sm");
    expect(screen.getByTestId("thread-body").className).not.toContain("opacity-50");
    expect(screen.getByTestId("thread-body").hasAttribute("data-snoozed")).toBe(true);
  });

  it("working (another thread's message started it; the snooze holds): its working status before the countdown", () => {
    renderSnoozed({ name: "Later work", state: "connected", status: "busy", statusReason: "working", statusChangedAtMs: Date.now() - 5_000, snoozedUntilMs: Date.now() + 2 * 3_600_000 + 60_000 });
    const work = screen.getByTestId("row-snoozed-working");
    expect(work.querySelector('[data-testid="row-status"]')?.getAttribute("data-kind")).toBe("working");
    expect(work.compareDocumentPosition(screen.getByTestId("row-snooze-left")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId("row-snooze-left").textContent).toBe("2h");
  });

  it.each<[string, ThreadView["snoozeEvent"], string, string]>([
    ["a pull request event", { kind: "pull-request", target: "acme/web#812", condition: "checks-done", args: {}, title: "Fix login", pluginName: "", label: "#812 checks", waitingFor: "checks finish on #812", sinceMs: 1 }, "#812 checks", "lucide-git-pull-request"],
    ["a plugin event", { kind: "plugin", target: "doc-preview/deploy", condition: "fired", args: {}, title: "Preview deployed", pluginName: "Doc Preview", label: "deploy", waitingFor: "Preview deployed (Doc Preview)", sinceMs: 1 }, "deploy", "lucide-plug"],
  ])("until an event (%s): its glyph and a short label where the countdown goes, not Saved", (_name, snoozeEvent, label, glyph) => {
    const row = renderSnoozed({ name: "Later work", savedAtMs: Date.now(), snoozeEvent });
    expect(row.textContent).toBe(`Later work${label}`);
    const mark = screen.getByTestId("row-snooze-event");
    expect(mark.className.split(" ")).toEqual(expect.arrayContaining(["text-caption-sm", "text-cf-sidebar-muted-foreground", "gap-1"]));
    expect(screen.getByTestId("snooze-event-icon").getAttribute("class")).toContain(glyph);
    expect(screen.queryByTestId("row-saved")).toBeNull();
    expect(screen.queryByTestId("row-snooze-left")).toBeNull();
  });
});

describe("SidebarRow footer headers", () => {
  it.each([
    ["working", "Working", 2, false],
    ["snoozed", "Snoozed", 3, true],
    ["archived", "Archived", 5, true],
  ] as const)("%s: label and count, a toggle button named by them", (section, label, count, collapsed) => {
    render(<SidebarRow row={{ key: `h:${section}`, kind: "header", section, label, count, collapsed }} selected={false} cursor={false} onActivate={() => undefined} />);
    const button = screen.getByRole("button", { name: `${label} ${String(count)}` });
    expect(button).toBe(screen.getByTestId(`${section}-header`));
    expect(screen.getByTestId(`${section}-label`).textContent).toBe(label);
    expect(screen.getByTestId(`${section}-count`).textContent).toBe(String(count));
    expect(button.getAttribute("aria-expanded")).toBe(collapsed ? "false" : "true");
  });

  it("the Snoozed header toggles only the Snoozed section", () => {
    useUiStore.setState({ workingCollapsed: false, snoozedCollapsed: true, archivedCollapsed: true });
    render(<SidebarRow row={{ key: "h:snoozed", kind: "header", section: "snoozed", label: "Snoozed", count: 1, collapsed: true }} selected={false} cursor={false} onActivate={() => undefined} />);
    fireEvent.click(screen.getByTestId("snoozed-header"));
    expect(useUiStore.getState()).toMatchObject({ workingCollapsed: false, snoozedCollapsed: false, archivedCollapsed: true });
  });
});

describe("SidebarRow linked PRs tag", () => {
  const SLUG = "o/r";
  const link = (number: number) => ({ slug: SLUG, number, url: `https://github.com/${SLUG}/pull/${String(number)}`, linkedAt: null, role: "none" as const, reviewHeadSha: "", reviewedAt: null });
  const pr = (number: number, state: PullRequestView["state"], o: Partial<PullRequestView> = {}) =>
    ({ repoSlug: SLUG, number, state, draft: false, title: `PR ${String(number)}`, updatedAtMs: 1, partial: false, nodeId: "", revision: 0, ...o }) as PullRequestView;
  const dashboard = (authored: PullRequestView[], recentlyMerged: PullRequestView[] = []) =>
    dashboardView({ authored, recentlyMerged });

  beforeEach(() => {
    pullRequestDetailResource.store.setState({ entries: {} });
    dashboardResource.store.setState({ entries: {} });
  });

  const tag = () => screen.queryByTestId("row-linked-prs");

  it.each([
    ["open: green, the PR icon", pr(142, "open"), "open", "success", "text-cf-success-text"],
    ["draft: the draft tone", pr(145, "open", { draft: true }), "draft", "draft", "text-cf-text-muted"],
    ["merged: the merged tone", pr(138, "merged"), "merged", "merged", "text-cf-highlight-text"],
  ])("one %s, the bare number", (_name, p, state, tone, cls) => {
    dashboardResource.set(DASHBOARD_KEY, { data: dashboard([p]) });
    renderRow({ linkedPullRequests: [link(p.number)] });
    const el = tag();
    expect(el?.textContent).toBe(String(p.number));
    expect(el?.getAttribute("data-state")).toBe(state);
    expect(el?.getAttribute("data-tone")).toBe(tone);
    expect(el?.className).toContain(cls);
    expect(el?.querySelector(`svg[aria-label="${state}"]`)).not.toBeNull();
  });

  it("has no tooltip of its own; the row's card opens over it and stays open coming from the row", () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    dashboardResource.set(DASHBOARD_KEY, { data: dashboard([pr(1, "open")]) });
    renderRow({ linkedPullRequests: [link(1)] });
    const t = tag() as HTMLElement;
    expect(t.hasAttribute("data-tip")).toBe(false);
    fireEvent.pointerMove(t, { pointerType: "mouse" });
    expect(cardOpen()).toBe(1);
    fireEvent.pointerOver(screen.getByTestId("thread-name"), { pointerType: "mouse", relatedTarget: t });
    fireEvent.pointerOver(t, { pointerType: "mouse", relatedTarget: screen.getByTestId("thread-name") });
    expect(cardOpen()).toBe(1);
  });

  it("one copy: a detail read after the dashboard shows", () => {
    dashboardResource.set(DASHBOARD_KEY, { data: dashboard([pr(142, "open", { updatedAtMs: 1 })]) });
    pullRequestDetailResource.set(pullRequestKey(SLUG, 142), { data: { pullRequest: pr(142, "merged", { updatedAtMs: 2 }) } as PullRequestDetailView });
    renderRow({ linkedPullRequests: [link(142)] });
    expect(tag()?.getAttribute("data-state")).toBe("merged");
  });

  it("a detail read later (a PR tab's) drops a closed one from the count", () => {
    dashboardResource.set(DASHBOARD_KEY, { data: dashboard([pr(142, "open"), pr(145, "open", { draft: true })], [pr(138, "merged")]) });
    renderRow({ linkedPullRequests: [link(138), link(145), link(142), link(131)] });
    // #131 is on no dashboard: it counts until its detail is read.
    expect(tag()?.textContent).toBe("+4");
    act(() => {
      pullRequestDetailResource.set(pullRequestKey(SLUG, 131), { data: { pullRequest: pr(131, "closed", { updatedAtMs: 2 }) } as PullRequestDetailView });
    });
    expect(tag()?.textContent).toBe("+3");
    expect(tag()?.getAttribute("data-state")).toBe("draft");
  });

  it("re-renders when the state moves", () => {
    dashboardResource.set(DASHBOARD_KEY, { data: dashboard([pr(142, "open")]) });
    renderRow({ linkedPullRequests: [link(142)] });
    expect(tag()?.getAttribute("data-state")).toBe("open");
    act(() => {
      dashboardResource.set(DASHBOARD_KEY, { data: dashboard([], [pr(142, "merged", { updatedAtMs: 2 })]) });
    });
    expect(tag()?.getAttribute("data-state")).toBe("merged");
  });
});

describe("SidebarRow linked PR tag click", () => {
  const link = (slug: string, number: number) => ({ slug, number, url: `https://github.com/${slug}/pull/${String(number)}`, linkedAt: null, role: "none" as const, reviewHeadSha: "", reviewedAt: null });

  beforeEach(() => {
    pullRequestDetailResource.store.setState({ entries: {} });
    dashboardResource.store.setState({ entries: {} });
    openPr.mockClear();
    showThreadInfo.mockClear();
  });

  function renderWith(o: Partial<ThreadView>, selected: { kind: "none" } | { kind: "thread"; id: string } = { kind: "none" }) {
    useUiStore.setState({ selection: selected as never });
    const onActivate = vi.fn();
    useThreadsStore.setState({ byId: { "s-1": thread(o) }, order: ["s-1"] });
    render(
      <TooltipProvider>
        <SidebarRow row={{ key: "s:s-1", kind: "thread", section: "idle", threadId: "s-1" }} selected={false} cursor={false} onActivate={onActivate} />
      </TooltipProvider>,
    );
    return onActivate;
  }

  it("one PR: selects the thread and opens the PR in a tab linked to it (the link's slug), without the focus, not the row's click", () => {
    const onActivate = renderWith({ linkedPullRequests: [link("Owner/Repo", 142)] });
    fireEvent.click(screen.getByTestId("row-linked-prs"));
    expect(onActivate).not.toHaveBeenCalled();
    expect(useUiStore.getState().selection).toEqual({ kind: "thread", id: "s-1" });
    expect(useUiStore.getState().cursorKey).toBe("s:s-1");
    expect(openPr).toHaveBeenCalledWith({ slug: "Owner/Repo", number: 142 }, "thread:s-1", { focus: false });
    expect(showThreadInfo).not.toHaveBeenCalled();
  });

  it("several: every counted one in the panel, the shown one last (active), closed ones left out", () => {
    pullRequestDetailResource.set(pullRequestKey("o/r", 3), { data: { pullRequest: { repoSlug: "o/r", number: 3, state: "closed", draft: false, title: "", updatedAtMs: 1, partial: false, nodeId: "", revision: 0 } } as PullRequestDetailView });
    pullRequestDetailResource.set(pullRequestKey("o/r", 1), { data: { pullRequest: { repoSlug: "o/r", number: 1, state: "open", draft: true, title: "", updatedAtMs: 1, partial: false, nodeId: "", revision: 0 } } as PullRequestDetailView });
    const onActivate = renderWith({ linkedPullRequests: [link("o/r", 1), link("o/r", 2), link("o/r", 3)] });
    expect(screen.getByTestId("row-linked-prs").textContent).toBe("+2");
    fireEvent.click(screen.getByTestId("row-linked-prs"));
    expect(onActivate).not.toHaveBeenCalled();
    expect(showThreadInfo).not.toHaveBeenCalled();
    expect(openPr.mock.calls).toEqual([
      [{ slug: "o/r", number: 2 }, "thread:s-1", { focus: false }],
      [{ slug: "o/r", number: 1 }, "thread:s-1", { focus: false }],
    ]);
    expect(useUiStore.getState().selection).toEqual({ kind: "thread", id: "s-1" });
  });

  it("several: the shown one's detail is read first, though its tab opens last", () => {
    const readOnce = vi.spyOn(pullRequestDetailResource, "readOnce").mockResolvedValue();
    renderWith({ linkedPullRequests: [link("o/r", 1), link("o/r", 2)] });
    fireEvent.click(screen.getByTestId("row-linked-prs"));
    const shown = openPr.mock.calls.at(-1)?.[0] as { number: number };
    expect(readOnce.mock.calls[0]).toEqual([pullRequestKey("o/r", shown.number)]);
    expect(readOnce).toHaveBeenCalledTimes(2);
    readOnce.mockRestore();
  });

  it("a hover on the tag warms the one a click would land on, not the others", async () => {
    const readOnce = vi.spyOn(pullRequestDetailResource, "readOnce").mockResolvedValue();
    renderWith({ linkedPullRequests: [link("o/r", 1), link("o/r", 2)] });
    fireEvent.pointerEnter(screen.getByTestId("row-linked-prs"));
    await vi.waitFor(() => {
      expect(readOnce).toHaveBeenCalledTimes(1);
    });
    fireEvent.click(screen.getByTestId("row-linked-prs"));
    const shown = openPr.mock.calls.at(-1)?.[0] as { number: number };
    expect(readOnce.mock.calls[0]).toEqual([pullRequestKey("o/r", shown.number)]);
    readOnce.mockRestore();
  });

  it("one PR of an already selected thread: the selection stays as it is", () => {
    const select = vi.spyOn(useUiStore.getState(), "select");
    renderWith({ linkedPullRequests: [link("o/r", 7)] }, { kind: "thread", id: "s-1" });
    fireEvent.click(screen.getByTestId("row-linked-prs"));
    expect(select).not.toHaveBeenCalled();
    expect(openPr).toHaveBeenCalledWith({ slug: "o/r", number: 7 }, "thread:s-1", { focus: false });
    select.mockRestore();
  });
});

describe("SidebarRow card (docs/notes/sidebar-thread-card.md)", () => {
  const SLUG = "o/r";
  const link = (number: number, at: number) => ({ slug: SLUG, number, url: `https://github.com/${SLUG}/pull/${String(number)}`, linkedAt: at, role: "none" as const, reviewHeadSha: "", reviewedAt: null });
  const pr = (number: number, state: PullRequestView["state"], o: Partial<PullRequestView> = {}) =>
    ({ repoSlug: SLUG, number, state, draft: false, title: `PR ${String(number)}`, updatedAtMs: 1, partial: false, nodeId: "", revision: 0, ...o }) as PullRequestView;
  const dashboard = (authored: PullRequestView[], recentlyMerged: PullRequestView[] = []) =>
    dashboardView({ authored, recentlyMerged });

  beforeEach(() => {
    pullRequestDetailResource.store.setState({ entries: {} });
    dashboardResource.store.setState({ entries: {} });
    useProjectsStore.setState({
      byId: {
        cf: { id: "cf", name: "code-foundry", git: true, githubSlug: "", remotes: [], worktrees: [{ path: "/src/cf", branch: "main", head: "a", isMain: true }, { path: "/wt/cf/feat-x", branch: "feat/x", head: "b", isMain: false }] },
        gp: { id: "gp", name: "ghostty-playground", git: true, githubSlug: "", remotes: [], worktrees: [{ path: "/src/gp", branch: "main", head: "c", isMain: true }, { path: "/wt/gp/cf-login", branch: "cf/login", head: "d", isMain: false }] },
        notes: { id: "notes", name: "writing", git: false, githubSlug: "", remotes: [], worktrees: [{ path: "/src/notes", branch: "", head: "", isMain: true }] },
      } as never,
      order: ["cf", "gp", "notes"],
    });
    useWorkspacesStore.setState({ byId: { "w-1": { id: "w-1", name: "login" } } as never });
  });

  /** Renders the row and opens its card (the provider's 500 ms delay on fake timers). */
  function openCard(o: Partial<ThreadView>): HTMLElement {
    vi.useFakeTimers();
    try {
      renderRow(o);
      fireEvent.pointerMove(screen.getByRole("option"), { pointerType: "mouse" });
      act(() => {
        vi.advanceTimersByTime(600);
      });
    } finally {
      vi.useRealTimers();
    }
    return screen.getAllByTestId("thread-tooltip")[0] as HTMLElement;
  }
  const ids = (card: HTMLElement) => Array.from(card.querySelectorAll(":scope > div")).map((e) => e.getAttribute("data-testid"));
  const text = (card: HTMLElement, id: string) => within(card).queryByTestId(id)?.textContent ?? null;

  it.each([
    ["the main checkout: Project folder", { worktreePath: "/src/cf" }, "Project folder", "main"],
    ["a worktree made for it: Fresh copy, no worktree chip on the branch", { worktreePath: "/wt/cf/feat-x", createdWorktree: true, branch: "feat/x" }, "Fresh copy", "feat/x"],
    ["a worktree the user picked: no place", { worktreePath: "/wt/cf/feat-x" }, null, "feat/x"],
  ])("one project, %s", (_name, o, place, branch) => {
    const card = openCard(o);
    expect(ids(card)).toEqual(["tip-name", "tip-project", "tip-branch", "tip-model"]);
    // Where it runs is muted text, like a workspace's count, not a chip.
    expect(text(card, "tip-project-meta")).toBe(place);
    expect(within(card).queryByTestId("tip-project-chip")).toBeNull();
    expect(text(card, "tip-branch")).toBe(branch);
  });

  it("a waiting thread's card says the daemon's whole reason and names its live children", () => {
    const kid = (id: string, name: string, o: Partial<ThreadView>) => thread({ id, name, createdBy: "s-1", archivedAtMs: null, snoozedUntilMs: null, ...o });
    const kids = {
      k1: kid("k1", "Inbox row layout", { status: "busy" }),
      k2: kid("k2", "Rewrite the row tests", { status: "idle", statusReason: "waiting on 1 child thread" }),
      k3: kid("k3", "Done one", { status: "attention", statusReason: "finished" }),
    };
    vi.useFakeTimers();
    try {
      useThreadsStore.setState({ byId: { "s-1": thread({ status: "idle", statusReason: "waiting on 2 child threads and 1 subagent", archivedAtMs: null, snoozedUntilMs: null }), ...kids }, order: ["s-1", "k1", "k2", "k3"] });
      render(
        <TooltipProvider>
          <SidebarRow row={{ key: "s:s-1", kind: "thread", section: "working", threadId: "s-1" }} selected={false} cursor={false} onActivate={() => undefined} />
        </TooltipProvider>,
      );
      fireEvent.pointerMove(screen.getByRole("option"), { pointerType: "mouse" });
      act(() => {
        vi.advanceTimersByTime(600);
      });
    } finally {
      vi.useRealTimers();
    }
    const card = screen.getAllByTestId("thread-tooltip")[0] as HTMLElement;
    expect(text(card, "tip-waiting")).toContain("Waiting on 2 child threads and 1 subagent");
    expect(within(card).getAllByTestId("tip-waiting-name").map((e) => e.textContent)).toEqual(["Inbox row layout", "Rewrite the row tests"]);
  });

  it("the linked PRs after the model, newest linked first, closed left out, state icon and number in the state's colour", () => {
    dashboardResource.set(DASHBOARD_KEY, { data: dashboard([pr(142, "open", { title: "Fix the login" }), pr(145, "open", { draft: true, title: "Draft it" })], [pr(138, "merged", { title: "Merged one" })]) });
    pullRequestDetailResource.set(pullRequestKey(SLUG, 131), { data: { pullRequest: pr(131, "closed") } as PullRequestDetailView });
    const card = openCard({ linkedPullRequests: [link(138, 1), link(131, 2), link(145, 3), link(142, 4), link(7, 5)] });
    expect(ids(card).at(-1)).toBe("tip-prs");
    const rows = within(card).getAllByTestId("tip-pr");
    expect(rows.map((r) => r.textContent)).toEqual(["#7", "#142Fix the login", "#145Draft it", "#138Merged one"]);
    expect(rows.map((r) => r.getAttribute("data-state"))).toEqual(["unknown", "open", "draft", "merged"]);
    expect(rows[1]?.querySelector("svg")?.getAttribute("class")).toContain("text-cf-success-text");
    expect(rows[1]?.querySelector("span")?.className).toContain("text-cf-success-text");
    expect(rows[2]?.querySelector('svg[aria-label="draft"]')).not.toBeNull();
    expect(rows[3]?.querySelector("span")?.className).toContain("text-cf-highlight-text");
    expect(rows[1]?.querySelector(".truncate")?.textContent).toBe("Fix the login");
    expect(within(card).queryByTestId("tip-prs-more")).toBeNull();
  });

  it("details read later (a PR tab's) fill in the open card: a closed one leaves, an unknown one gets its state and title", () => {
    dashboardResource.set(DASHBOARD_KEY, { data: dashboard([pr(142, "open", { title: "Fix the login" })]) });
    const card = openCard({ linkedPullRequests: [link(142, 1), link(147, 2), link(131, 3)] });
    expect(within(card).getAllByTestId("tip-pr").map((r) => [r.textContent, r.getAttribute("data-state")])).toEqual([
      ["#131", "unknown"],
      ["#147", "unknown"],
      ["#142Fix the login", "open"],
    ]);
    act(() => {
      pullRequestDetailResource.set(pullRequestKey(SLUG, 131), { data: { pullRequest: pr(131, "closed") } as PullRequestDetailView });
      pullRequestDetailResource.set(pullRequestKey(SLUG, 147), { data: { pullRequest: pr(147, "open", { title: "Link them" }) } as PullRequestDetailView });
    });
    const rows = within(screen.getAllByTestId("thread-tooltip")[0] as HTMLElement).getAllByTestId("tip-pr");
    expect(rows.map((r) => [r.textContent, r.getAttribute("data-state")])).toEqual([
      ["#147Link them", "open"],
      ["#142Fix the login", "open"],
    ]);
  });

  it("an orphan's card: Created by its recorded name (removed), muted, under the status; none for the user's thread", () => {
    const card = openCard({ name: "Allow cookies", status: "attention", statusReason: "permission: Bash rm -rf cookies", createdBy: "s-gone", createdByName: "Fix login redirect" });
    const by = within(card).getByTestId("tip-created-by");
    expect(by.textContent).toBe("Created by Fix login redirect (removed)");
    expect(by.dataset.removed).toBe("true");
    expect(ids(card)).toEqual(["tip-name", "tip-status", "tip-created-by", "tip-project", "tip-branch", "tip-model"]);
    cleanup();
    expect(within(openCard({ name: "Mine" })).queryByTestId("tip-created-by")).toBeNull();
  });

  it("an automatically saved thread's card says so in full, after the status; none for a thread the user saved", () => {
    const card = openCard({ name: "Later work", state: "disconnected", savedAtMs: Date.now(), autoSavedAfterMs: 3 * 86_400_000 });
    expect(text(card, "tip-auto-saved")).toBe("Saved automatically after 3 days without activity");
    expect(ids(card).indexOf("tip-auto-saved")).toBe(1);
    cleanup();
    expect(within(openCard({ name: "Mine", savedAtMs: Date.now(), autoSavedAfterMs: null })).queryByTestId("tip-auto-saved")).toBeNull();
    cleanup();
    // A mark with no save (never published so) shows nothing.
    expect(within(openCard({ name: "Gone", savedAtMs: null, autoSavedAfterMs: 86_400_000 })).queryByTestId("tip-auto-saved")).toBeNull();
    cleanup();
    // Snoozed until an event: the card says what it waits on, not that it was saved automatically.
    const evented = openCard({ name: "Waits", state: "disconnected", savedAtMs: Date.now(), autoSavedAfterMs: 86_400_000, snoozeEvent: { kind: "pull-request", target: "acme/web#812", condition: "checks-done", args: {}, title: "Fix login", pluginName: "", label: "#812 checks", waitingFor: "checks finish on #812", sinceMs: 1 } });
    expect(within(evented).queryByTestId("tip-auto-saved")).toBeNull();
  });
});

describe("SidebarRow card status time", () => {
  function openCard(o: Partial<ThreadView>): HTMLElement {
    vi.useFakeTimers();
    try {
      renderRow(o);
      fireEvent.pointerMove(screen.getByRole("option"), { pointerType: "mouse" });
      act(() => {
        vi.advanceTimersByTime(600);
      });
    } finally {
      vi.useRealTimers();
    }
    return screen.getAllByTestId("thread-tooltip")[0] as HTMLElement;
  }

  it.each<[string, Partial<ThreadView>, string, string]>([
    ["a permission prompt: its whole text, for 6m", { status: "attention", statusReason: "permission: Do you want to create hello.txt and then run the whole test suite?" }, "Needs input · Do you want to create hello.txt and then run the whole test suite? · for 6m", "amber"],
    ["a plan: for 6m", { status: "attention", statusReason: "plan: Claude has written up a plan" }, "Plan ready for review · for 6m", "amber"],
    ["a question: for 6m", { status: "attention", statusReason: "question: Which one?" }, "Asked a question · for 6m", "amber"],
    ["an error: for 6m", { status: "attention", statusReason: "error: model_not_found" }, "Error · model_not_found · for 6m", "red"],
    ["interrupted: for 6m", { state: "disconnected", status: "error", statusReason: "interrupted" }, "Interrupted while working · for 6m", "red"],
    ["done: 6m ago, green", { status: "attention", statusReason: "finished" }, "Finished 6m ago", "emerald"],
    ["woken: 6m ago, as the dock strip says it", { state: "disconnected", status: "attention", statusReason: "snooze ended" }, "Snooze ended · 6m ago", "amber"],
  ])("%s", (_name, o, text, tone) => {
    const card = openCard({ ...o, statusChangedAtMs: Date.now() - 6 * MIN - 5_000 });
    const st = within(card).getByTestId("tip-status");
    expect(st.textContent).toBe(text);
    expect(st.getAttribute("data-tone")).toBe(tone);
    if (tone !== "emerald") expect(st.className).toContain(tone === "amber" ? "text-cf-warning-text" : "text-cf-error-text");
    expect(within(card).getByTestId("tip-status-time").className).toContain("text-cf-text-muted");
  });
});

describe("SidebarRow line 1 of a multi-project thread: the run-in project only", () => {
  beforeEach(() => {
    useProjectsStore.setState({
      byId: {
        cf: { id: "cf", name: "code-foundry", git: true, githubSlug: "", remotes: [], worktrees: [{ path: "/src/cf", branch: "main", head: "a", isMain: true }] },
        gp: { id: "gp", name: "ghostty-playground", git: true, githubSlug: "", remotes: [], worktrees: [{ path: "/wt/gp/cf-login", branch: "cf/login", head: "d", isMain: false }] },
      } as never,
      order: ["cf", "gp"],
    });
    useWorkspacesStore.setState({ byId: { "w-1": { id: "w-1", name: "login" } } as never });
  });

  it.each([
    ["a workspace thread", { projectId: "gp", projectIds: ["cf", "gp"], workspaceId: "w-1", worktreePath: "/wt/gp/cf-login", createdWorktree: true, branch: "cf/login" }, "ghostty-playground", "cf/login"],
    ["an unnamed set", { projectId: "cf", projectIds: ["cf", "gp"], worktreePath: "/src/cf" }, "code-foundry", "main"],
    ["a thread in its workspace's folder: no project, so the workspace's name", { projectId: "", projectIds: ["cf", "gp"], workspaceId: "w-1", worktreePath: "/home/.code-foundry/workspaces/w-1", createdWorktree: true, branch: "cf/login" }, "login", "cf/login"],
  ])("%s: the Layers glyph, then the project", (_name, o, project, branch) => {
    renderRow(o);
    expect(screen.getByTestId("row-project").textContent).toBe(project);
    expect(screen.getByTestId("row-workspace").getAttribute("class")).toContain("lucide-layers");
    expect(screen.getByTestId("row-branch").textContent).toBe(branch);
  });
});

describe("a thread's setup", () => {
  const step = (kind: "worktree" | "fetch", status: "running" | "failed" | "pending", ref = "") => ({ kind, projectId: "cf", projectName: "code-foundry", ref, branch: "", status, startedAtMs: null, endedAtMs: null, error: "", warning: "", refAtMs: null, existing: false });
  const setup = (phase: "running" | "failed" | "cancelled", steps: ReturnType<typeof step>[] = []) => ({ phase, startedAtMs: NOW, endedAtMs: null, steps, error: "", background: true });

  it("running: no Snooze on the row, which the daemon would refuse", () => {
    renderRow({ worktreePath: "", state: "starting", status: "busy", statusReason: "setting up", setup: setup("running", [step("worktree", "running")]) });
    expect(screen.queryByTestId("row-snooze")).toBeNull();
    expect(screen.getByTestId("row-archive")).toBeTruthy();
  });
});

describe("SidebarRow card: a snooze until an event (docs/notes/snooze-until-event.md)", () => {
  function openCard(o: Partial<ThreadView>, section: "snoozed" | "idle" = "idle"): HTMLElement {
    vi.useFakeTimers();
    try {
      useThreadsStore.setState({ byId: { "s-1": thread({ state: "disconnected", status: "idle", statusReason: "at prompt", ...o }) }, order: ["s-1"] });
      render(
        <TooltipProvider>
          <SidebarRow row={{ key: "s:s-1", kind: "thread", section, threadId: "s-1" }} selected={false} cursor={false} onActivate={() => undefined} />
        </TooltipProvider>,
      );
      fireEvent.pointerMove(screen.getByRole("option"), { pointerType: "mouse" });
      act(() => {
        vi.advanceTimersByTime(600);
      });
    } finally {
      vi.useRealTimers();
    }
    return screen.getAllByTestId("thread-tooltip")[0] as HTMLElement;
  }

  it("says in full what the snoozed row waits for", () => {
    const card = openCard(
      { savedAtMs: Date.now(), snoozeEvent: { kind: "pull-request", target: "acme/web#812", condition: "checks-done", args: {}, title: "Fix login", pluginName: "", label: "#812 checks", waitingFor: "checks finish on #812", sinceMs: 1 } },
      "snoozed",
    );
    expect(within(card).getByTestId("tip-snooze-event").textContent).toBe("Snoozed until checks finish on #812");
  });

  it("says what ended the snooze while the thread reads snooze ended, and nothing once cleared", () => {
    const card = openCard({ status: "attention", statusReason: "snooze ended", statusChangedAtMs: Date.now() - 60_000, snoozeEndedBy: "Checks failed on #812 (2 of 14)" });
    expect(within(card).getByTestId("tip-snooze-event").textContent).toBe("Checks failed on #812 (2 of 14)");
    cleanup();
    expect(within(openCard({ snoozeEndedBy: "Checks failed on #812 (2 of 14)" })).queryByTestId("tip-snooze-event")).toBeNull();
  });
});
