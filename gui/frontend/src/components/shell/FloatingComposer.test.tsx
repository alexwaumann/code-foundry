// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDraft, updateDraft } from "@/stores/compose";
import type { ThreadItemView } from "@/api/thread";
import { useDictationStore } from "@/stores/dictation";
import { useSettingsStore } from "@/stores/settings";
import { useThreadStore } from "@/stores/thread";
import { threadDraftKey } from "@/stores/threadActions";
import { seedComposer, settle } from "@/test/composerWorld";
import { daemon, invocationsOf, refuse } from "@/test/daemonFakes";
import { addThreads, CF, thread } from "@/test/projectsWorld";
import { layoutOf, pane, row, seedLayout, space, tab } from "@/test/shellLayout";

vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
vi.mock("@/api/project", async (orig) => ({ ...(await orig<typeof import("@/api/project")>()), ...(await import("@/test/composerFakes")).projectFakes }));
vi.mock("@/api/filesystem", async (orig) => ({ ...(await orig<typeof import("@/api/filesystem")>()), ...(await import("@/test/composerFakes")).filesystemFakes }));
vi.mock("@/api/dictation", async (orig) => ({ ...(await orig<typeof import("@/api/dictation")>()), ...(await import("@/test/dictation")).fakeDictationApi }));
// The Watch the expanded card holds: counted, never streamed.
const watching = new Map<string, number>();
vi.mock("@/stores/thread", async (orig) => ({
  ...(await orig<typeof import("@/stores/thread")>()),
  startThreadWatch: (id: string) => {
    watching.set(id, (watching.get(id) ?? 0) + 1);
    return () => {
      watching.set(id, (watching.get(id) ?? 0) - 1);
    };
  },
}));
// Bodies as markers.
vi.mock("@/components/thread/ThreadPane", () => ({ ThreadPane: ({ threadId }: { threadId: string }) => <div data-testid="body" data-body={`thread:${threadId}`} /> }));
vi.mock("@/components/diff/DiffView", () => ({ DiffView: ({ tabId }: { tabId: string }) => <div data-testid="body" data-body={`diff:${tabId}`} /> }));
vi.mock("@/components/compose/Composer", async (orig) => ({ ...(await orig<typeof import("@/components/compose/Composer")>()), Composer: () => <div data-testid="body" data-body="compose" /> }));

const { PaneView } = await import("./PaneView");
const { resetLayout } = await import("@/stores/layout");
const { resetShellView, useShellViewStore } = await import("@/stores/shellView");
const { enterFullscreen, leaveFullscreen } = await import("@/shell/fullscreen");

const RECT = { x: 0, y: 0, w: 1200, h: 800, rail: false };
let ID = "s-f1";
let seq = 0;

/** One pane holding the thread's tab, its diff, an empty composer and an unlinked terminal, `active` shown. */
async function showing(active: string): Promise<void> {
  const tabs = [tab("t-th", "thread", ID), tab("t-d", "diff", ID, { params: { project: "repo-cf", worktree: CF } }), tab("t-c", "compose"), tab("t-free", "terminal", "", { params: { terminal: "t-9" } })];
  await act(async () => {
    await seedLayout(layoutOf([space(row("s-r", [pane("p-1", tabs, active)]), "p-1")]));
  });
}

const floating = () => screen.queryByTestId("floating-composer");
const sends = () => invocationsOf("thread.send").map((i) => i.args);

beforeEach(() => {
  ID = `s-f${String(++seq)}`;
  watching.clear();
  seedComposer();
  useSettingsStore.setState((s) => ({ snapshot: s.snapshot ? { ...s.snapshot, values: { ...s.snapshot.values, "dictation.enabled": "false" } } : s.snapshot }));
  addThreads(thread(ID, { name: "Refactor sidebar tree", state: "connected", status: "idle", worktreePath: CF, checkoutPaths: [{ projectId: "repo-cf", path: CF }] }));
  act(() => {
    useThreadStore.setState({ logs: { [ID]: { seq: 1, byId: {}, order: [], pending: [], mcp: null, commands: [], agents: [] } } });
  });
  resetLayout();
  resetShellView();
});

afterEach(() => {
  cleanup();
  leaveFullscreen();
  resetLayout();
  resetShellView();
  useThreadStore.setState({ logs: {} });
});

describe("which full-screened tab gets the floating composer", () => {
  it("a linked surface does, only in full screen", async () => {
    await showing("t-d");
    render(<PaneView paneId="p-1" rect={RECT} focused />);
    expect(floating()).toBeNull();
    act(() => {
      enterFullscreen();
    });
    expect(floating()?.getAttribute("data-thread-id")).toBe(ID);
    expect(screen.getByTestId("floating-composer-pill").textContent).toContain("Refactor sidebar tree");
  });

  it.each(["t-th", "t-c", "t-free"])("%s (the thread itself, a composer, an unlinked tab) does not", async (active) => {
    await showing(active);
    render(<PaneView paneId="p-1" rect={RECT} focused />);
    act(() => {
      enterFullscreen();
    });
    expect(floating()).toBeNull();
  });
});

describe("the floating composer", () => {
  async function fullscreenDiff(): Promise<void> {
    await showing("t-d");
    render(<PaneView paneId="p-1" rect={RECT} focused />);
    act(() => {
      enterFullscreen();
    });
  }

  it("is a pill that holds no stream; a click expands it into the thread's composer, which holds the thread's Watch", async () => {
    await fullscreenDiff();
    expect(watching.get(ID) ?? 0).toBe(0);
    expect(screen.queryByTestId("thread-composer")).toBeNull();
    fireEvent.click(screen.getByTestId("floating-composer-pill"));
    await settle();
    expect(floating()?.hasAttribute("data-expanded")).toBe(true);
    expect(screen.getByTestId("thread-composer")).toBeTruthy();
    expect(screen.getByTestId("floating-composer-chip").textContent).toContain("Refactor sidebar tree");
    expect(watching.get(ID)).toBe(1);
  });

  it("⌘L expands it", async () => {
    await fullscreenDiff();
    fireEvent.keyDown(window, { key: "l", metaKey: true });
    await settle();
    expect(useShellViewStore.getState().floating.expanded).toBe(true);
  });

  it("shows the thread's own draft: the same text as in the thread's pane", async () => {
    act(() => {
      updateDraft(threadDraftKey(ID), { text: "Drop the added line" });
    });
    await fullscreenDiff();
    fireEvent.click(screen.getByTestId("floating-composer-pill"));
    await settle();
    expect(screen.getByTestId("composer-input").textContent).toBe("Drop the added line");
  });

  it("sends to the thread from its draft, then collapses to the pill with the draft emptied", async () => {
    await fullscreenDiff();
    fireEvent.click(screen.getByTestId("floating-composer-pill"));
    await settle();
    act(() => {
      updateDraft(threadDraftKey(ID), { text: "Keep the rest of the hunk" });
    });
    act(() => {
      fireEvent.click(screen.getByTestId("thread-send"));
    });
    await settle(20);
    expect(sends().map((s) => [s.thread, s.text])).toEqual([[ID, "Keep the rest of the hunk"]]);
    expect(getDraft(threadDraftKey(ID)).text).toBe("");
    expect(useShellViewStore.getState().floating.expanded).toBe(false);
    expect(screen.getByTestId("floating-composer-pill")).toBeTruthy();
  });

  it("a send the daemon refuses stays expanded with its draft and the error", async () => {
    daemon.handlers.set("thread.send", () => {
      throw refuse("The thread is gone.");
    });
    await fullscreenDiff();
    fireEvent.click(screen.getByTestId("floating-composer-pill"));
    await settle();
    act(() => {
      updateDraft(threadDraftKey(ID), { text: "Keep the rest of the hunk" });
    });
    act(() => {
      fireEvent.click(screen.getByTestId("thread-send"));
    });
    await settle(20);
    expect(sends()).toHaveLength(1);
    expect(getDraft(threadDraftKey(ID))).toMatchObject({ text: "Keep the rest of the hunk", error: "The thread is gone.", phase: "idle" });
    expect(useShellViewStore.getState().floating.expanded).toBe(true);
  });

  it("Escape in it collapses it and stays in full screen", async () => {
    await fullscreenDiff();
    fireEvent.click(screen.getByTestId("floating-composer-pill"));
    await settle();
    fireEvent.keyDown(screen.getByTestId("composer-input"), { key: "Escape" });
    expect(useShellViewStore.getState().floating.expanded).toBe(false);
    expect(useShellViewStore.getState().fullscreen).not.toBe("");
  });

  describe("⌘L is left alone", () => {
    it("under a dialog: no expand, the keyboard stays", async () => {
      await fullscreenDiff();
      const dialog = document.createElement("div");
      dialog.setAttribute("data-slot", "dialog-content");
      dialog.setAttribute("data-state", "open");
      dialog.innerHTML = "<button>OK</button>";
      document.body.append(dialog);
      const ok = dialog.querySelector("button") as HTMLButtonElement;
      ok.focus();
      try {
        fireEvent.keyDown(ok, { key: "l", metaKey: true });
        await settle();
        expect(useShellViewStore.getState().floating.expanded).toBe(false);
        expect(document.activeElement).toBe(ok);
      } finally {
        dialog.remove();
      }
    });

    it("when a command the user bound to it already took it", async () => {
      // The keymap's listener is installed first and prevents the chord it runs.
      const prevent = (e: KeyboardEvent) => {
        e.preventDefault();
      };
      window.addEventListener("keydown", prevent, { capture: true });
      try {
        await fullscreenDiff();
        fireEvent.keyDown(window, { key: "l", metaKey: true });
        await settle();
        expect(useShellViewStore.getState().floating.expanded).toBe(false);
      } finally {
        window.removeEventListener("keydown", prevent, { capture: true });
      }
    });
  });

  describe("Escape goes to what inside has a use for it first", () => {
    async function expanded(): Promise<void> {
      await fullscreenDiff();
      fireEvent.click(screen.getByTestId("floating-composer-pill"));
      await settle();
      expect(useShellViewStore.getState().floating.expanded).toBe(true);
    }

    it("the deny reason closes, the composer stays; Escape from the prompt then collapses it", async () => {
      const perm: ThreadItemView = {
        parentToolUseId: "",
        createdAtMs: 1,
        updatedAtMs: 1,
        streaming: false,
        id: "perm-1",
        ordinal: 1,
        kind: "permission",
        request: { requestId: "req-1", toolName: "Bash", displayName: "Bash", title: "", description: "", toolUseId: "tu-1", agentId: "", blockedPath: "", decisionReason: "", inputJson: JSON.stringify({ command: "ls" }), suggestionsJson: "", state: "pending", decision: "", message: "", answers: {} },
      };
      act(() => {
        useThreadStore.setState({ logs: { [ID]: { seq: 1, byId: { [perm.id]: perm }, order: [perm.id], pending: [{ requestId: "req-1", itemId: "perm-1", question: false, toolName: "Bash", summary: "Bash ls" }], mcp: null, commands: [], agents: [] } }, synced: { [ID]: true } });
      });
      await expanded();
      fireEvent.click(screen.getByTestId("thread-permission-deny"));
      await settle();
      fireEvent.keyDown(screen.getByTestId("thread-deny-reason"), { key: "Escape" });
      await settle();
      expect(screen.queryByTestId("thread-deny-reason")).toBeNull();
      expect(useShellViewStore.getState().floating.expanded).toBe(true);
      fireEvent.keyDown(screen.getByTestId("composer-input"), { key: "Escape" });
      expect(useShellViewStore.getState().floating.expanded).toBe(false);
    });

    it("an open completion card (empty: the editor names no listbox) is left to close first", async () => {
      await expanded();
      // The card as the prompt draws it for "@zzzz" with nothing found (no aria-controls on the editor).
      const card = document.createElement("div");
      card.setAttribute("data-testid", "completion-card");
      screen.getByTestId("composer-input").parentElement?.append(card);
      fireEvent.keyDown(screen.getByTestId("composer-input"), { key: "Escape" });
      expect(useShellViewStore.getState().floating.expanded).toBe(true);
      card.remove();
    });

    it("dictating: Escape is dictation's (it stops), the composer stays", async () => {
      await expanded();
      act(() => {
        useDictationStore.setState({ active: { clientId: "c-1", phase: "listening", sessionId: "d-1", startedAtMs: 1 } });
      });
      try {
        fireEvent.keyDown(screen.getByTestId("composer-input"), { key: "Escape" });
        expect(useShellViewStore.getState().floating.expanded).toBe(true);
      } finally {
        act(() => {
          useDictationStore.setState({ active: null });
        });
      }
    });

    it("collapsed, Escape on the pill is the window's", async () => {
      await fullscreenDiff();
      const pill = screen.getByTestId("floating-composer-pill");
      const e = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      pill.dispatchEvent(e);
      expect(e.defaultPrevented).toBe(false);
    });
  });

  it("the pill and the chip are one button: a click toggles it both ways, and there is no other collapse control", async () => {
    await fullscreenDiff();
    const pill = screen.getByTestId("floating-composer-pill");
    expect(pill.tagName).toBe("BUTTON");
    expect(pill.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(pill);
    await settle();
    const chip = screen.getByTestId("floating-composer-chip");
    expect(chip.tagName).toBe("BUTTON");
    expect(chip.getAttribute("aria-expanded")).toBe("true");
    expect(within(floating() as HTMLElement).getAllByRole("button", { expanded: true })).toEqual([chip]);
    expect(screen.queryByTestId("floating-composer-collapse")).toBeNull();
    fireEvent.click(chip);
    expect(useShellViewStore.getState().floating.expanded).toBe(false);
    expect(screen.getByTestId("floating-composer-pill")).toBeTruthy();
    expect(screen.queryByTestId("thread-composer")).toBeNull();
  });

  it("switching to the thread's own tab keeps full screen and drops the floating composer", async () => {
    await fullscreenDiff();
    await showing("t-th");
    expect(floating()).toBeNull();
    expect(screen.getByTestId("shell-pane").hasAttribute("data-fullscreen")).toBe(true);
  });
});

describe("a child's surface: the composer writes to the lead unless the child is open", () => {
  let CHILD = "";
  beforeEach(() => {
    CHILD = `${ID}-kid`;
    addThreads(thread(CHILD, { name: "Daemon half", state: "connected", status: "idle", createdBy: ID, worktreePath: CF, checkoutPaths: [{ projectId: "repo-cf", path: CF }] }));
    act(() => {
      useThreadStore.setState((s) => ({ logs: { ...s.logs, [CHILD]: { seq: 1, byId: {}, order: [], pending: [], mcp: null, commands: [], agents: [] } } }));
    });
  });

  /** The child's diff full screen in p-1; p-2 holds `others` (the child's thread tab when `childOpen`). */
  async function childDiff(childOpen: boolean): Promise<void> {
    const others = [tab("t-prs", "prs"), ...(childOpen ? [tab("t-kid", "thread", CHILD)] : [])];
    await act(async () => {
      await seedLayout(layoutOf([space(row("s-r", [pane("p-1", [tab("t-d", "diff", CHILD, { params: { project: "repo-cf", worktree: CF } })], "t-d"), pane("p-2", others, "t-prs")]), "p-1")]));
    });
  }

  it("names the lead and sends to it while the child has no tab in the space", async () => {
    await childDiff(false);
    render(<PaneView paneId="p-1" rect={RECT} focused />);
    act(() => {
      enterFullscreen();
    });
    expect(floating()?.getAttribute("data-thread-id")).toBe(ID);
    expect(screen.getByTestId("floating-composer-pill").textContent).toContain("Refactor sidebar tree");
    fireEvent.click(screen.getByTestId("floating-composer-pill"));
    await settle();
    expect(watching.get(ID)).toBe(1);
    expect(watching.get(CHILD) ?? 0).toBe(0);
    act(() => {
      updateDraft(threadDraftKey(ID), { text: "Ask the child to keep the hunk" });
    });
    act(() => {
      fireEvent.click(screen.getByTestId("thread-send"));
    });
    await settle(20);
    expect(sends().map((s) => [s.thread, s.text])).toEqual([[ID, "Ask the child to keep the hunk"]]);
  });

  it("follows the child's tab opening and closing while full screen is on", async () => {
    await childDiff(false);
    render(<PaneView paneId="p-1" rect={RECT} focused />);
    act(() => {
      enterFullscreen();
    });
    await childDiff(true);
    expect(floating()?.getAttribute("data-thread-id")).toBe(CHILD);
    expect(screen.getByTestId("floating-composer-pill").textContent).toContain("Daemon half");
    await childDiff(false);
    expect(floating()?.getAttribute("data-thread-id")).toBe(ID);
    expect(screen.getByTestId("floating-composer-pill").textContent).toContain("Refactor sidebar tree");
  });
});
