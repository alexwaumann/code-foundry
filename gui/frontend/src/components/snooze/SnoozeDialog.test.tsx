import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadView } from "@/api/threads";

const snoozeThread = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));
vi.mock("@/stores/threadActions", async (orig) => ({ ...(await orig<typeof import("@/stores/threadActions")>()), snoozeThread }));
const snoozeThreads = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));
vi.mock("@/stores/bulkThreadActions", () => ({ snoozeThreads }));
vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
vi.mock("@/api/events", async (orig) => ({ ...(await orig<typeof import("@/api/events")>()), currentClientId: () => "w1" }));
const notify = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notify", async (orig) => ({ ...(await orig<typeof import("@/lib/notify")>()), notify }));
const { daemon, invocationsOf, refuse, resetDaemon } = await import("@/test/daemonFakes");

const { AppDialogOutlet } = await import("@/components/dialog/AppDialogOutlet");
const { openedDialogs } = await import("@/lib/openDialog");
const { useThreadsStore } = await import("@/stores/threads");
const { closeAsked } = await import("@/stores/askedDialog");
const { SnoozeUntil, openSnoozeDialog, openSnoozeDialogFor, presentAskedSnooze } = await import("./openSnoozeDialog");

// Wed Oct 14 2026, 1:12 PM local.
const NOW = new Date(2026, 9, 14, 13, 12).getTime();

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout", "queueMicrotask"] });
  useThreadsStore.setState({ byId: { "s-1": { id: "s-1", name: "Bump wails to v3.1" } as ThreadView }, order: ["s-1"] });
  resetDaemon();
  render(<AppDialogOutlet />);
});

afterEach(() => {
  cleanup();
  // The outlet going ends what it drew, on a microtask (lib/openDialog.ts).
  vi.runAllTicks();
  vi.useRealTimers();
  vi.clearAllMocks();
});

/** Whether the Snooze until dialog shows (in the app's outlet). */
const shows = () => openedDialogs.getState().some((e) => e.open && e.definition === (SnoozeUntil as unknown));

/** The dialog as a snooze menu's "Pick a date and time…" opens it, for s-1. */
function open(): void {
  act(() => {
    openSnoozeDialog("s-1");
    vi.runAllTicks();
  });
}

const day = (iso: string) => document.querySelector<HTMLButtonElement>(`[data-day="${iso}"]`);
/** The day and time it comes back: the note at the left of the buttons. */
const summary = () => document.querySelector("[data-slot=dialog-buttons-note]")?.textContent;

describe("SnoozeDialog", () => {
  it("asks until when, the thread's name under it; this month with tomorrow selected, today outlined, past days disabled, 9:00 AM", () => {
    open();
    expect(screen.getByRole("heading", { name: "Snooze until" })).toBeTruthy();
    expect(screen.getByTestId("snooze-dialog-thread").textContent).toBe("Bump wails to v3.1");
    expect(screen.getByTestId("snooze-month").textContent).toBe("October 2026");
    expect(day("2026-10-15")?.getAttribute("aria-selected")).toBe("true");
    expect(day("2026-10-14")?.dataset.today).toBe("true");
    expect(day("2026-10-14")?.disabled).toBe(false);
    expect(day("2026-10-13")?.disabled).toBe(true);
    expect(day("2026-09-27")?.disabled).toBe(true);
    expect(screen.getByTestId<HTMLInputElement>("snooze-time").value).toBe("09:00");
    expect(summary()).toBe("Thu, Oct 15 at 9:00 AM");
    expect(screen.getByTestId<HTMLButtonElement>("snooze-prev-month").disabled).toBe(true);
  });

  it("snoozes until the picked day and time (local), and closes", () => {
    open();
    fireEvent.click(day("2026-10-16") as HTMLButtonElement);
    fireEvent.change(screen.getByTestId("snooze-time"), { target: { value: "14:30" } });
    expect(summary()).toBe("Fri, Oct 16 at 2:30 PM");
    fireEvent.click(screen.getByTestId("snooze-submit"));
    expect(snoozeThread).toHaveBeenCalledWith("s-1", new Date(2026, 9, 16, 14, 30).getTime());
    expect(shows()).toBe(false);
  });

  it("a time already past today disables Snooze and says so in a line of its own; a later one today enables it", () => {
    open();
    fireEvent.click(day("2026-10-14") as HTMLButtonElement);
    const submit = screen.getByTestId<HTMLButtonElement>("snooze-submit");
    expect(submit.disabled).toBe(true);
    expect(screen.getByTestId("snooze-past").textContent).toBe("That time has passed: pick a later one.");
    expect(summary()).toBe("Wed, Oct 14 at 9:00 AM");
    fireEvent.change(screen.getByTestId("snooze-time"), { target: { value: "17:00" } });
    expect(submit.disabled).toBe(false);
    expect(screen.queryByTestId("snooze-past")).toBeNull();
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
    expect(summary()).toBe("Thu, Dec 3 at 9:00 AM");
    fireEvent.click(screen.getByTestId("snooze-prev-month"));
    fireEvent.click(screen.getByTestId("snooze-prev-month"));
    expect(screen.getByTestId("snooze-month").textContent).toBe("October 2026");
  });

  it("has Cancel and Snooze alone: Save for later is the Snooze menu's own entry", () => {
    open();
    expect(screen.getAllByRole("button").filter((b) => b.dataset.slot === "dialog-button").map((b) => b.textContent)).toEqual(["Cancel", "Snooze"]);
  });

  it("⌘Enter snoozes; Enter in the time field does not", () => {
    open();
    const time = screen.getByTestId("snooze-time");
    fireEvent.keyDown(time, { key: "Enter" });
    expect(snoozeThread).not.toHaveBeenCalled();
    fireEvent.keyDown(time, { key: "Enter", metaKey: true });
    expect(snoozeThread).toHaveBeenCalledWith("s-1", new Date(2026, 9, 15, 9, 0).getTime());
  });

  it("Cancel closes without snoozing", () => {
    open();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(shows()).toBe(false);
    expect(snoozeThread).not.toHaveBeenCalled();
  });

  it("for several threads (the sidebar's selection): the count under the title, one snooze for all of them", () => {
    useThreadsStore.setState({
      byId: { "s-1": { id: "s-1", name: "A", savedAtMs: null } as ThreadView, "s-2": { id: "s-2", name: "B", savedAtMs: null } as ThreadView },
      order: ["s-1", "s-2"],
    });
    act(() => {
      openSnoozeDialogFor(["s-1", "s-2"]);
      vi.runAllTicks();
    });
    expect(screen.getByTestId("snooze-dialog-thread").textContent).toBe("2 threads");
    fireEvent.click(screen.getByTestId("snooze-submit"));
    expect(snoozeThreads).toHaveBeenCalledWith(["s-1", "s-2"], new Date(2026, 9, 15, 9, 0).getTime());
    expect(snoozeThread).not.toHaveBeenCalled();
  });
});

// thread.snooze with ask (./openSnoozeDialog.ts): the dialog starts on the time the call gave, and
// its own thread.snooze answers the caller; it stays open until that runs, and closing it is
// the user's no.
describe("SnoozeDialog for a caller's ask", () => {
  const answers = () => invocationsOf("dialog.answered").map((i) => i.args);
  function openAsked(untilMs?: number, id = "d1"): void {
    // The window's context for the thread's run (stores/context) reads where it works.
    useThreadsStore.setState({ byId: { "s-1": { id: "s-1", name: "Bump wails to v3.1", worktreePath: "/w", projectId: "", projectIds: [], workspaceId: "" } as unknown as ThreadView }, order: ["s-1"] });
    act(() => {
      presentAskedSnooze({ thread: "s-1", ...(untilMs !== undefined && { at: String(untilMs) }), id, window: "w1" });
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
    expect(shows()).toBe(false);
    expect(answers()).toEqual([]);
  });

  it("a refused snooze leaves it open for the caller, whose answer is the next Snooze that runs", async () => {
    daemon.handlers.set("thread.snooze", () => {
      throw refuse("no thread s-1");
    });
    openAsked();
    await act(async () => {
      fireEvent.click(screen.getByTestId("snooze-submit"));
      await Promise.resolve();
    });
    expect(shows()).toBe(true);
    // The refusal stays in it, with no toast.
    expect(screen.getByTestId("snooze-error").textContent).toBe("no thread s-1");
    expect(notify).not.toHaveBeenCalled();
    expect(answers()).toEqual([]);
    daemon.handlers.delete("thread.snooze");
    await act(async () => {
      fireEvent.click(screen.getByTestId("snooze-submit"));
      await Promise.resolve();
    });
    expect(invocationsOf("thread.snooze").at(-1)?.args).toEqual({ at: new Date(2026, 9, 15, 9, 0).toISOString(), thread: "s-1", dialog: "d1", window: "w1" });
    expect(shows()).toBe(false);
    expect(answers()).toEqual([]);
  });

  it("a refused snooze, then closed: the caller hears the refusal that it showed", async () => {
    daemon.handlers.set("thread.snooze", () => {
      throw refuse("no thread s-1");
    });
    openAsked();
    await act(async () => {
      fireEvent.click(screen.getByTestId("snooze-submit"));
      await Promise.resolve();
    });
    expect(screen.getByTestId("snooze-error").textContent).toBe("no thread s-1");
    expect(answers()).toEqual([]);
    await escape();
    expect(shows()).toBe(false);
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "refused", value: "no thread s-1" }]);
  });

  it("a refused snooze, then another time typed: the refusal goes, and a close is the user's no", async () => {
    daemon.handlers.set("thread.snooze", () => {
      throw refuse("no thread s-1");
    });
    openAsked();
    await act(async () => {
      fireEvent.click(screen.getByTestId("snooze-submit"));
      await Promise.resolve();
    });
    expect(screen.getByTestId("snooze-error").textContent).toBe("no thread s-1");
    fireEvent.change(screen.getByTestId("snooze-time"), { target: { value: "10:30" } });
    expect(screen.queryByTestId("snooze-error")).toBeNull();
    await escape();
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "declined" }]);
  });

  /** Snooze pressed with thread.snooze held until the returned release; `end` ends it (a throw: the daemon's refusal). */
  async function snoozeHeld(end: () => unknown = () => ({ message: "", resultJson: "" })) {
    let release!: () => void;
    const released = new Promise<void>((r) => {
      release = r;
    });
    daemon.handlers.set("thread.snooze", async () => {
      await released;
      return end() as never;
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId("snooze-submit"));
      await Promise.resolve();
    });
    return async () => {
      await act(async () => {
        release();
        for (let i = 0; i < 5; i++) await Promise.resolve();
      });
    };
  }
  const escape = async () => {
    await act(async () => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
      await Promise.resolve();
    });
  };

  it("pending while its snooze runs: a second press sends nothing", async () => {
    openAsked();
    const release = await snoozeHeld();
    const submit = screen.getByTestId<HTMLButtonElement>("snooze-submit");
    expect(submit.textContent).toBe("Snoozing…");
    fireEvent.click(submit);
    await release();
    expect(invocationsOf("thread.snooze")).toHaveLength(1);
    expect(shows()).toBe(false);
  });

  it("closed while its snooze runs, then snoozed: the daemon's run was the caller's answer, and nothing more is said", async () => {
    openAsked();
    const release = await snoozeHeld();
    await escape();
    expect(shows()).toBe(false);
    expect(answers()).toEqual([]);
    await release();
    expect(answers()).toEqual([]);
    expect(notify).not.toHaveBeenCalled();
  });

  it("closed while its snooze runs, then refused: the caller hears the refusal, and a toast says it", async () => {
    openAsked();
    const release = await snoozeHeld(() => {
      throw refuse("no thread s-1");
    });
    await escape();
    expect(answers()).toEqual([]);
    await release();
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "refused", value: "no thread s-1" }]);
    expect(notify).toHaveBeenCalledWith({ level: "error", title: "Could not snooze", description: "no thread s-1" });
  });

  it("several threads, some of which could not be snoozed: it closes, and the toast names what failed", async () => {
    useThreadsStore.setState({ byId: { "s-1": { id: "s-1", name: "One", worktreePath: "/w" } as unknown as ThreadView, "s-2": { id: "s-2", name: "Two", worktreePath: "/w" } as unknown as ThreadView }, order: ["s-1", "s-2"] });
    daemon.handlers.set("thread.snooze", () => ({ message: "", resultJson: JSON.stringify({ done: ["s-1"], failed: [{ id: "s-2", error: "s-2 is running" }] }) }));
    act(() => {
      presentAskedSnooze({ thread: "s-1,s-2", id: "d1", window: "w1" });
      vi.runAllTicks();
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId("snooze-submit"));
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
    expect(shows()).toBe(false);
    expect(notify).toHaveBeenCalledWith({ level: "warning", title: "1 snoozed, 1 failed", description: "s-2 is running" });
    expect(answers()).toEqual([]);
  });

  it("its thread removed by something else while it shows: it closes, and the caller hears that the thread went", async () => {
    openAsked();
    expect(shows()).toBe(true);
    await act(async () => {
      useThreadsStore.setState({ byId: {}, order: [] });
      await Promise.resolve();
    });
    expect(shows()).toBe(false);
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "declined", value: "the thread was removed while its dialog was open" }]);
    expect(invocationsOf("thread.snooze")).toHaveLength(0);
  });

  it("for several threads: it stays while one of them is left, and closes once they have all gone", async () => {
    const two = { "s-1": { id: "s-1", name: "One", worktreePath: "/w" } as unknown as ThreadView, "s-2": { id: "s-2", name: "Two", worktreePath: "/w" } as unknown as ThreadView };
    useThreadsStore.setState({ byId: two, order: ["s-1", "s-2"] });
    act(() => {
      presentAskedSnooze({ thread: "s-1,s-2", id: "d1", window: "w1" });
      vi.runAllTicks();
    });
    await act(async () => {
      useThreadsStore.setState({ byId: { "s-2": two["s-2"] }, order: ["s-2"] });
      await Promise.resolve();
    });
    expect(shows()).toBe(true);
    await act(async () => {
      useThreadsStore.setState({ byId: {}, order: [] });
      await Promise.resolve();
    });
    expect(shows()).toBe(false);
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "declined", value: "the threads were removed while their dialog was open" }]);
  });

  it("Cancel is the user's no", async () => {
    openAsked();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await Promise.resolve();
    });
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "declined" }]);
    expect(invocationsOf("thread.snooze")).toHaveLength(0);
  });

  it("a second ask while it shows is busy, and the open one keeps what the user picked", () => {
    openAsked();
    fireEvent.click(day("2026-10-16") as HTMLButtonElement);
    openAsked(undefined, "d2");
    expect(answers()).toEqual([{ dialog: "d2", window: "w1", answer: "busy" }]);
    expect(day("2026-10-16")?.getAttribute("aria-selected")).toBe("true");
  });

  it("a call that names no thread hears why", () => {
    act(() => {
      presentAskedSnooze({ id: "d1", window: "w1" });
    });
    expect(shows()).toBe(false);
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "declined", value: "the call named no thread to snooze" }]);
  });

  it("the daemon closing it (its caller went) takes it away, and nothing is answered", async () => {
    openAsked();
    await act(async () => {
      closeAsked({ id: "d1", window: "w1" });
      await Promise.resolve();
    });
    expect(shows()).toBe(false);
    expect(answers()).toEqual([]);
  });
});
