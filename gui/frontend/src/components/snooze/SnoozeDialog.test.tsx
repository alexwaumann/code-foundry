import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadView } from "@/api/threads";

const snoozeThread = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));
const saveThreadForLater = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));
vi.mock("@/stores/threadActions", async (orig) => ({ ...(await orig<typeof import("@/stores/threadActions")>()), snoozeThread, saveThreadForLater }));
const snoozeThreads = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));
const saveThreadsForLater = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));
vi.mock("@/stores/bulkThreadActions", () => ({ snoozeThreads, saveThreadsForLater }));
vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
const { daemon, invocationsOf, refuse, resetDaemon } = await import("@/test/daemonFakes");

const { SnoozeDialog } = await import("./SnoozeDialog");
const { useThreadsStore } = await import("@/stores/threads");
const { openSnoozeDialog, openSnoozeDialogFor, useSnoozeDialogStore } = await import("@/stores/snoozeDialog");

// Wed Oct 14 2026, 1:12 PM local.
const NOW = new Date(2026, 9, 14, 13, 12).getTime();

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout", "queueMicrotask"] });
  useThreadsStore.setState({ byId: { "s-1": { id: "s-1", name: "Bump wails to v3.1" } as ThreadView }, order: ["s-1"] });
  useSnoozeDialogStore.setState({ open: false, threadId: "", ids: [], seq: 0, untilMs: null, asked: null });
  resetDaemon();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

function open(): void {
  render(<SnoozeDialog />);
  act(() => {
    openSnoozeDialog("s-1");
    vi.runAllTicks();
  });
}

const day = (iso: string) => document.querySelector<HTMLButtonElement>(`[data-day="${iso}"]`);

describe("SnoozeDialog", () => {
  it("titles the thread, shows this month with tomorrow selected, today outlined, past days disabled, 9:00 AM", () => {
    open();
    expect(screen.getByRole("heading", { name: "Snooze “Bump wails to v3.1”" })).toBeTruthy();
    expect(screen.getByTestId("snooze-month").textContent).toBe("October 2026");
    expect(day("2026-10-15")?.getAttribute("aria-selected")).toBe("true");
    expect(day("2026-10-14")?.dataset.today).toBe("true");
    expect(day("2026-10-14")?.disabled).toBe(false);
    expect(day("2026-10-13")?.disabled).toBe(true);
    expect(day("2026-09-27")?.disabled).toBe(true);
    expect(screen.getByTestId<HTMLInputElement>("snooze-time").value).toBe("09:00");
    expect(screen.getByTestId("snooze-summary").textContent).toBe("Thu, Oct 15");
    expect(screen.getByTestId<HTMLButtonElement>("snooze-prev-month").disabled).toBe(true);
  });

  it("snoozes until the picked day and time (local), and closes", () => {
    open();
    fireEvent.click(day("2026-10-16") as HTMLButtonElement);
    fireEvent.change(screen.getByTestId("snooze-time"), { target: { value: "14:30" } });
    expect(screen.getByTestId("snooze-summary").textContent).toBe("Fri, Oct 16");
    fireEvent.click(screen.getByTestId("snooze-submit"));
    expect(snoozeThread).toHaveBeenCalledWith("s-1", new Date(2026, 9, 16, 14, 30).getTime());
    expect(useSnoozeDialogStore.getState().open).toBe(false);
  });

  it("a time already past today disables Snooze; a later one today enables it", () => {
    open();
    fireEvent.click(day("2026-10-14") as HTMLButtonElement);
    const submit = screen.getByTestId<HTMLButtonElement>("snooze-submit");
    expect(submit.disabled).toBe(true);
    expect(screen.getByTestId("snooze-summary").textContent).toBe("In the past");
    fireEvent.change(screen.getByTestId("snooze-time"), { target: { value: "17:00" } });
    expect(submit.disabled).toBe(false);
    fireEvent.change(screen.getByTestId("snooze-time"), { target: { value: "" } });
    expect(submit.disabled).toBe(true);
  });

  it("steps months; a day of the next month shows that month", () => {
    open();
    fireEvent.click(screen.getByTestId("snooze-next-month"));
    expect(screen.getByTestId("snooze-month").textContent).toBe("November 2026");
    expect(screen.getByTestId<HTMLButtonElement>("snooze-prev-month").disabled).toBe(false);
    fireEvent.click(day("2026-12-03") as HTMLButtonElement); // a trailing day of November's last week
    expect(screen.getByTestId("snooze-month").textContent).toBe("December 2026");
    expect(screen.getByTestId("snooze-summary").textContent).toBe("Thu, Dec 3");
    fireEvent.click(screen.getByTestId("snooze-prev-month"));
    fireEvent.click(screen.getByTestId("snooze-prev-month"));
    expect(screen.getByTestId("snooze-month").textContent).toBe("October 2026");
  });

  it("Save for later saves the thread with no time, and closes", () => {
    open();
    fireEvent.click(screen.getByTestId("snooze-dialog-save"));
    expect(saveThreadForLater).toHaveBeenCalledWith("s-1");
    expect(snoozeThread).not.toHaveBeenCalled();
    expect(useSnoozeDialogStore.getState().open).toBe(false);
  });

  it("a thread already saved says so instead of offering it", () => {
    useThreadsStore.setState({ byId: { "s-1": { id: "s-1", name: "Bump wails to v3.1", savedAtMs: NOW } as ThreadView }, order: ["s-1"] });
    open();
    expect(screen.getByTestId("snooze-dialog-saved").textContent).toBe("Saved for later");
    expect(screen.queryByTestId("snooze-dialog-save")).toBeNull();
  });

  it("Cancel closes without snoozing", () => {
    open();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(useSnoozeDialogStore.getState().open).toBe(false);
    expect(snoozeThread).not.toHaveBeenCalled();
  });

  it("for several threads (the sidebar's selection): titled by the count, one snooze or save for all of them", () => {
    useThreadsStore.setState({
      byId: { "s-1": { id: "s-1", name: "A", savedAtMs: null } as ThreadView, "s-2": { id: "s-2", name: "B", savedAtMs: null } as ThreadView },
      order: ["s-1", "s-2"],
    });
    render(<SnoozeDialog />);
    act(() => {
      openSnoozeDialogFor(["s-1", "s-2"]);
      vi.runAllTicks();
    });
    expect(screen.getByRole("dialog").textContent).toContain("Snooze 2 threads");
    fireEvent.click(screen.getByTestId("snooze-submit"));
    expect(snoozeThreads).toHaveBeenCalledWith(["s-1", "s-2"], new Date(2026, 9, 15, 9, 0).getTime());
    expect(snoozeThread).not.toHaveBeenCalled();
    act(() => {
      openSnoozeDialogFor(["s-1", "s-2"]);
      vi.runAllTicks();
    });
    fireEvent.click(screen.getByTestId("snooze-dialog-save"));
    expect(saveThreadsForLater).toHaveBeenCalledWith(["s-1", "s-2"]);
  });

  it("for several threads, one already saved: no Save for later", () => {
    useThreadsStore.setState({
      byId: { "s-1": { id: "s-1", name: "A", savedAtMs: 5 } as ThreadView, "s-2": { id: "s-2", name: "B", savedAtMs: null } as ThreadView },
      order: ["s-1", "s-2"],
    });
    render(<SnoozeDialog />);
    act(() => {
      openSnoozeDialogFor(["s-1", "s-2"]);
      vi.runAllTicks();
    });
    expect(screen.queryByTestId("snooze-dialog-save")).toBeNull();
    expect(screen.queryByTestId("snooze-dialog-saved")).toBeNull();
  });
});

// thread.snooze with ask (stores/snoozeDialog): the dialog starts on the time the call gave, and
// its own thread.snooze answers the caller; it stays open until that runs, and closing it is
// the user's no.
describe("SnoozeDialog for a caller's ask", () => {
  const asked = { id: "d1", window: "w1" };
  function openAsked(untilMs?: number): void {
    // The window's context for the thread's run (stores/context) reads where it works.
    useThreadsStore.setState({ byId: { "s-1": { id: "s-1", name: "Bump wails to v3.1", worktreePath: "/w", projectId: "", projectIds: [], workspaceId: "" } as unknown as ThreadView }, order: ["s-1"] });
    render(<SnoozeDialog />);
    act(() => {
      openSnoozeDialogFor(["s-1"], { ...(untilMs !== undefined && { untilMs }), asked });
      vi.runAllTicks();
    });
  }

  it("starts on the time given, and its Snooze is the caller's answer", async () => {
    openAsked(new Date(2026, 9, 20, 7, 45).getTime());
    expect(day("2026-10-20")?.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId<HTMLInputElement>("snooze-time").value).toBe("07:45");
    await act(async () => {
      fireEvent.click(screen.getByTestId("snooze-submit"));
      await Promise.resolve();
    });
    expect(invocationsOf("thread.snooze").map((i) => i.args)).toEqual([{ at: new Date(2026, 9, 20, 7, 45).toISOString(), thread: "s-1", dialog: "d1", window: "w1" }]);
    expect(snoozeThread).not.toHaveBeenCalled();
    expect(useSnoozeDialogStore.getState()).toMatchObject({ open: false, asked: null });
    expect(invocationsOf("dialog.answered")).toHaveLength(0);
  });

  it("a refused snooze leaves it open for the caller; Save for later is an answer too", async () => {
    daemon.handlers.set("thread.snooze", () => {
      throw refuse("no thread s-1");
    });
    openAsked();
    await act(async () => {
      fireEvent.click(screen.getByTestId("snooze-submit"));
      await Promise.resolve();
    });
    expect(useSnoozeDialogStore.getState()).toMatchObject({ open: true, asked });
    daemon.handlers.delete("thread.snooze");
    await act(async () => {
      fireEvent.click(screen.getByTestId("snooze-dialog-save"));
      await Promise.resolve();
    });
    expect(invocationsOf("thread.snooze").at(-1)?.args).toEqual({ save: "true", thread: "s-1", dialog: "d1", window: "w1" });
    expect(useSnoozeDialogStore.getState()).toMatchObject({ open: false, asked: null });
  });

  it("Cancel is the user's no", () => {
    openAsked();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(invocationsOf("dialog.answered").map((i) => i.args)).toEqual([{ dialog: "d1", window: "w1", answer: "declined" }]);
    expect(invocationsOf("thread.snooze")).toHaveLength(0);
  });
});
