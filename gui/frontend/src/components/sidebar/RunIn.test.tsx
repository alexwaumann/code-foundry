import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandView } from "@/api/command";
import type { ThreadView } from "@/api/threads";

vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
vi.mock("@/lib/notify", () => ({ notify: vi.fn(), notifyProgress: vi.fn(), dismissNotice: vi.fn() }));

const { ContextMenu, ContextMenuTrigger } = await import("@/components/ui/context-menu");
const { RowMenu } = await import("./RowMenu");
const { SidebarRow } = await import("./SidebarRow");
const { RunInPicker } = await import("@/components/palette/RunInPicker");
const { useCommandsStore } = await import("@/stores/commands");
const { useThreadsStore } = await import("@/stores/threads");
const { useUiStore } = await import("@/stores/ui");
const { daemon, invocationsOf, lastInvocation, refuse, resetDaemon } = await import("@/test/daemonFakes");
const { moveQuery, openRunInPicker, useMovePickerStore } = await import("@/stores/movePicker");
const { addThreads, addWorkspace, addWorktrees, CF, GP, seedWorld, thread, worktree } = await import("@/test/projectsWorld");

/**
 * Run in (thread.move) for a workspace thread, over the mock's world: a workspace "login"
 * over code-foundry and ghostty-playground with a thread "driver" running in
 * ghostty-playground. The row menu's members, the palette's picker, the args and context
 * they send, and the row's queued move. Queuing until the thread is idle, and the worktree
 * the move lands in, are the daemon's (internal/store/thread runin_test.go).
 */

const LOGIN = `${CF.replace("/src/code-foundry", "")}/.code-foundry/worktrees/alexwaumann/code-foundry/cf-login`;
let ws = "";

function cmd(name: string): CommandView {
  return { name, title: name, description: "", category: "Thread", args: [], keybindings: [], available: true };
}

beforeEach(() => {
  resetDaemon();
  seedWorld();
  ws = addWorkspace("login", ["repo-cf", "repo-gp"]).id;
  act(() => {
    addThreads(
      thread("s-drv", { name: "driver", projectId: "repo-gp", worktreePath: GP, workspaceId: ws, projectIds: ["repo-cf", "repo-gp"], branch: "cf/login", linkedPullRequests: [] }),
      thread("s-one", { name: "solo", linkedPullRequests: [] }),
    );
  });
  useCommandsStore.setState({ commands: [cmd("thread.pin"), cmd("thread.archive"), cmd("thread.snooze"), cmd("thread.move")] });
  daemon.commands = [...useCommandsStore.getState().commands];
  useUiStore.setState({ selection: { kind: "thread", id: "s-drv" } });
});
afterEach(cleanup);

function openRowMenu(id: string): HTMLElement {
  render(
    <ContextMenu>
      <ContextMenuTrigger data-testid="row">row</ContextMenuTrigger>
      <RowMenu id={id} />
    </ContextMenu>,
  );
  fireEvent.contextMenu(screen.getByTestId("row"));
  return screen.getByTestId("row-menu");
}

describe("Run in", () => {
  it("the row menu's Run in ▸ lists the workspace folder and the projects, the current one disabled; a pick runs thread.move", async () => {
    const menu = openRowMenu("s-drv");
    fireEvent.pointerMove(within(menu).getByTestId("menu-run-in"), { pointerType: "mouse" });
    fireEvent.keyDown(within(menu).getByTestId("menu-run-in"), { key: "ArrowRight" });
    const members = await screen.findByTestId("menu-run-in-members");
    expect([...members.querySelectorAll("[data-member]")].map((m) => m.getAttribute("data-member"))).toEqual(["workspace", "repo-cf", "repo-gp"]);
    expect(members.querySelector('[data-member="workspace"]')?.textContent).toContain("Workspace");
    const here = members.querySelector('[data-member="repo-gp"]');
    expect(here?.textContent).toContain("runs here");
    expect(here?.hasAttribute("data-disabled")).toBe(true);
    fireEvent.click(members.querySelector('[data-member="repo-cf"]') as HTMLElement);
    await vi.waitFor(() => {
      expect(lastInvocation("thread.move")).toBeDefined();
    });
    expect(lastInvocation("thread.move")).toMatchObject({ args: { project: "repo-cf" }, context: { activeThreadId: "s-drv", activeWorkspaceId: ws, activeView: "thread" } });
  });

  it("a one-project thread's row menu has no Run in", () => {
    const menu = openRowMenu("s-one");
    expect(within(menu).queryByTestId("menu-run-in")).toBeNull();
  });

  it("the palette's picker lists the members, the current one running here; a pick closes it and runs thread.move", async () => {
    const close = vi.fn();
    render(<RunInPicker threadId="s-drv" close={close} />);
    const picker = screen.getByTestId("runin-picker");
    expect(picker.querySelector('[data-member="repo-gp"]')?.textContent).toContain("runs here");
    fireEvent.click(picker.querySelector('[data-member="repo-cf"]') as HTMLElement);
    expect(close).toHaveBeenCalledOnce();
    await vi.waitFor(() => {
      expect(lastInvocation("thread.move")).toMatchObject({ args: { project: "repo-cf" }, context: { activeThreadId: "s-drv", activeWorkspaceId: ws } });
    });
  });

  it("the row keeps its place while a move is queued (the card says it), then shows the project it runs in", () => {
    // The checkout the daemon makes for the move (code-foundry on the thread's branch).
    act(() => {
      addWorktrees("repo-cf", worktree("repo-cf", LOGIN, "cf/login"));
    });
    act(() => {
      useThreadsStore.setState((s) => ({ byId: { ...s.byId, "s-drv": { ...(s.byId["s-drv"] as ThreadView), pendingWorktreePath: LOGIN } } }));
    });
    render(<SidebarRow row={{ key: "s:s-drv", kind: "thread", section: "idle", threadId: "s-drv" }} selected={false} cursor={false} onActivate={() => undefined} />);
    act(() => {
      useThreadsStore.setState((s) => ({ byId: { ...s.byId, "s-drv": { ...(s.byId["s-drv"] as ThreadView), projectId: "repo-cf", worktreePath: LOGIN, pendingWorktreePath: "" } } }));
    });
    expect(screen.getByTestId("row-project").textContent).toBe("code-foundry");
    expect(screen.getByTestId("row-branch").textContent).toBe("cf/login");
  });
});

// thread.move with ask for a thread with somewhere else to run: the palette's Run In page, filtered
// on the project the call gave. Its pick answers the caller; the palette closing without one is
// the user's no.
describe("Run In for a caller's ask", () => {
  const asked = { id: "d1", window: "w1" };
  beforeEach(() => {
    useMovePickerStore.setState({ open: null, sending: {}, query: "", asked: null, askedThread: "", runIn: false });
  });
  async function openAsked(): Promise<void> {
    expect(openRunInPicker("s-drv", { query: "code", asked })).toBe(true);
    await vi.waitFor(() => {
      expect(useUiStore.getState().palette).toMatchObject({ open: true, page: "runin", threadId: "s-drv" });
    });
  }

  it("filters on the project given, and its pick is the answer", async () => {
    await openAsked();
    render(<RunInPicker threadId="s-drv" close={() => {
          useUiStore.getState().closePalette();
        }} />);
    const picker = screen.getByTestId("runin-picker");
    expect(within(picker).getByRole<HTMLInputElement>("combobox").value).toBe("code");
    fireEvent.click(picker.querySelector('[data-member="repo-cf"]') as HTMLElement);
    await vi.waitFor(() => {
      expect(lastInvocation("thread.move")?.args).toEqual({ project: "repo-cf", dialog: "d1", window: "w1" });
    });
    expect(invocationsOf("dialog.answered")).toHaveLength(0);
  });

  function pick(member: string): void {
    render(<RunInPicker threadId="s-drv" close={() => {
          useUiStore.getState().closePalette();
        }} />);
    fireEvent.click(screen.getByTestId("runin-picker").querySelector(`[data-member="${member}"]`) as HTMLElement);
  }

  // The daemon's runFromDialog answers nobody for a refused run: Run In opens again with the ask,
  // as the move picker does, rather than leave the caller waiting with nothing on screen.
  it("a refused run opens Run In again for the ask", async () => {
    daemon.handlers.set("thread.move", () => {
      throw refuse("thread s-drv is stopping; try again in a moment");
    });
    await openAsked();
    pick("repo-cf");
    await vi.waitFor(() => {
      expect(useMovePickerStore.getState()).toMatchObject({ asked, askedThread: "s-drv", runIn: true });
    });
    expect(useUiStore.getState().palette).toMatchObject({ open: true, page: "runin", threadId: "s-drv" });
    expect(invocationsOf("dialog.answered")).toHaveLength(0);
  });

  it("a refused run with nowhere left to run tells the caller that it could not show", async () => {
    daemon.handlers.set("thread.move", () => {
      act(() => {
        useThreadsStore.setState((s) => ({ byId: { ...s.byId, "s-drv": { ...(s.byId["s-drv"] as ThreadView), workspaceId: "", projectIds: ["repo-gp"] } } }));
      });
      throw refuse("thread s-drv has no other checkout to run in");
    });
    await openAsked();
    pick("repo-cf");
    await vi.waitFor(() => {
      expect(invocationsOf("dialog.answered").map((i) => i.args.answer)).toEqual(["declined"]);
    });
    expect(invocationsOf("dialog.answered")[0]?.args.value).toMatch(/^the move was refused, and the picker could not open again/);
  });

  it("the palette closing without a pick is the user's no", async () => {
    await openAsked();
    act(() => {
      useUiStore.getState().closePalette();
    });
    await vi.waitFor(() => {
      expect(invocationsOf("dialog.answered").map((i) => i.args)).toEqual([{ dialog: "d1", window: "w1", answer: "declined" }]);
    });
    expect(invocationsOf("thread.move")).toHaveLength(0);
  });
});

// A page gives ids, which the pickers' filters do not match: the filter starts with the name.
it("a picker's filter starts with the name of the project or workspace given by id", () => {
  expect(moveQuery("repo-cf")).toBe("code-foundry");
  expect(moveQuery(ws)).toBe("login");
  expect(moveQuery("code")).toBe("code");
  expect(moveQuery(undefined)).toBe("");
});
