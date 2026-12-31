import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { note, noteEvent } from "@/test/notificationFakes";

const notify = vi.hoisted(() => vi.fn());
const dismissNotice = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notify", () => ({ notify, dismissNotice, notifyProgress: vi.fn() }));
const runCommandForResult = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<{ message: string; resultJson: string } | null>>(() => Promise.resolve({ message: "", resultJson: "{}" })));
vi.mock("@/stores/commands", async (orig) => ({ ...(await orig<typeof import("@/stores/commands")>()), runCommandForResult }));

const { applyNotificationEvent, resetNotifications, setBellOpen, useNotificationsStore } = await import("./notifications");
const { arrivalToastId, MORE_TOAST_ID, raiseArrivalToasts, resetArrivalToasts } = await import("./notificationToasts");
import { isValidElement } from "react";
import type { Notice } from "@/lib/notify";
import type { NotificationCornerProps } from "@/components/notifications/NotificationCorner";
import type { NotificationEventView } from "@/api/notifications";

/** The notification source's handler, as stores/events.ts runs it. */
function deliver(ev: NotificationEventView, at = 0): void {
  applyNotificationEvent(ev);
  raiseArrivalToasts(ev, at);
}

const notices = () => notify.mock.calls.map((c) => c[0] as Notice);

/** The props of a toast's corner (the NotificationCorner element it was given). */
function cornerOf(t: Notice | undefined): NotificationCornerProps {
  if (!isValidElement<NotificationCornerProps>(t?.corner)) throw new Error("no corner");
  return t.corner.props;
}

beforeEach(() => {
  resetNotifications();
  resetArrivalToasts();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("arrival toasts", () => {
  it("a connect's snapshot sets the baseline and toasts nothing, a reconnect's too", () => {
    deliver(noteEvent([note("a"), note("b")]));
    deliver(noteEvent([note("a"), note("b"), note("c")]));
    expect(notify).not.toHaveBeenCalled();
  });

  it("an arrival toasts with its level, title, body and buttons, times out, and has the card's corner in place of a close button", () => {
    const n = note("a", { level: "warning", title: "Waiting to deploy", body: "Stage Promote", actions: [{ label: "Continue", kind: "command", resolves: true, url: "" }, { label: "Open build", kind: "open", resolves: false, url: "https://x" }] });
    deliver(noteEvent([n], ["a"]));
    const [t] = notices();
    // The time of every toast with a button (lib/notify): none of its own.
    expect(t).toMatchObject({ id: arrivalToastId("a"), level: "warning", title: "Waiting to deploy", description: "Stage Promote" });
    expect(t?.duration).toBeUndefined();
    expect(t?.sticky ?? false).toBe(false);
    expect(t?.closable ?? false).toBe(false);
    expect(t?.buttons?.map((b) => b.label)).toEqual(["Continue", "Open build"]);
    expect(cornerOf(t)).toMatchObject({ id: "a", inToast: true });
  });

  it("a time-sensitive arrival times out like any other; no body is no description", () => {
    deliver(noteEvent([note("a", { timeSensitive: true })], ["a"]));
    expect(notices()[0]).toMatchObject({ description: undefined });
    expect(notices()[0]?.duration).toBeUndefined();
    expect(notices()[0]?.sticky ?? false).toBe(false);
  });

  it("the corner's Dismiss or snooze preset takes the toast down at the press", () => {
    deliver(noteEvent([note("a")], ["a"]));
    cornerOf(notices()[0]).onAct?.();
    expect(dismissNotice).toHaveBeenCalledWith(arrivalToastId("a"));
  });

  it("the snooze menu holds the toast up while open and gives it its time again once shut", () => {
    deliver(noteEvent([note("a")], ["a"]));
    const corner = cornerOf(notices()[0]);
    corner.onMenuOpenChange?.(true);
    expect(notices().at(-1)).toMatchObject({ id: arrivalToastId("a"), duration: Infinity });
    corner.onMenuOpenChange?.(false);
    expect(notices().at(-1)).toMatchObject({ id: arrivalToastId("a") });
    expect(notices().at(-1)?.duration).toBeUndefined();
  });

  it("a menu shutting never raises a toast that is down: closed by its time, or by a preset", () => {
    deliver(noteEvent([note("a"), note("b")], ["a", "b"]));
    const [a, b] = notices();
    a?.onClose?.();
    cornerOf(a).onMenuOpenChange?.(false);
    cornerOf(b).onAct?.();
    cornerOf(b).onMenuOpenChange?.(false);
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it("a button runs notification.act with its number", async () => {
    const n = note("n-1", { actions: [{ label: "Continue", kind: "command", resolves: true, url: "" }, { label: "Abort", kind: "command", resolves: true, url: "" }] });
    deliver(noteEvent([n], ["n-1"]));
    notices()[0]?.buttons?.[1]?.onClick();
    await Promise.resolve();
    expect(runCommandForResult).toHaveBeenCalledWith("notification.act", { notification: "n-1", action: "2" }, expect.objectContaining({ quiet: true }));
  });

  it("a failed action toasts at level error with the button's name and the reason", async () => {
    runCommandForResult.mockImplementationOnce((...args: unknown[]) => {
      (args[2] as { onError: (m: string) => void }).onError("the plugin is not running");
      return Promise.resolve(null);
    });
    deliver(noteEvent([note("n-1", { actions: [{ label: "Continue", kind: "command", resolves: true, url: "" }] })], ["n-1"]));
    notices()[0]?.buttons?.[0]?.onClick();
    await vi.waitFor(() => {
      expect(notify).toHaveBeenLastCalledWith({ level: "error", title: "Continue failed", description: "the plugin is not running" });
    });
  });

  it("an update never toasts", () => {
    deliver(noteEvent([note("a")]));
    deliver(noteEvent([note("a", { title: "Changed" })], [], ["a"]));
    expect(notify).not.toHaveBeenCalled();
  });

  it("nothing while the bell is open", () => {
    setBellOpen(true);
    deliver(noteEvent([note("a")], ["a"]));
    expect(notify).not.toHaveBeenCalled();
  });

  it("past the cap: two toasts, then one 'N more' toast whose Open opens the bell", () => {
    deliver(noteEvent([note("a"), note("b"), note("c"), note("d")], ["a", "b", "c", "d"]));
    expect(notices().map((t) => t.id)).toEqual([arrivalToastId("a"), arrivalToastId("b"), MORE_TOAST_ID]);
    const more = notices()[2];
    expect(more?.title).toBe("2 more notifications");
    more?.action?.onClick();
    expect(useNotificationsStore.getState().open).toBe(true);
  });

  it("a toast goes when its notification leaves the bell", () => {
    deliver(noteEvent([note("a"), note("b")], ["a", "b"]));
    deliver(noteEvent([note("b")]));
    expect(dismissNotice).toHaveBeenCalledWith(arrivalToastId("a"));
    expect(dismissNotice).not.toHaveBeenCalledWith(arrivalToastId("b"));
  });
});

describe("the store", () => {
  it("keeps the snapshot and the event's time-sensitive arrivals, and counts events", () => {
    deliver(noteEvent([note("u", { timeSensitive: true }), note("n")], ["u", "n"]));
    const s = useNotificationsStore.getState();
    expect(s.seq).toBe(1);
    expect(s.timeSensitiveArrived).toEqual(["u"]);
    expect(s.snapshot?.timeSensitive).toBe(1);
  });
});
