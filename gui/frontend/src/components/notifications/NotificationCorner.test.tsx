import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as string[]);
vi.mock("@/stores/notificationActions", () => ({
  dismissNotification: (id: string) => {
    calls.push(`dismiss ${id}`);
    return Promise.resolve(true);
  },
  snoozeNotification: () => Promise.resolve(true),
}));

const { NotificationCorner } = await import("./NotificationCorner");

afterEach(() => {
  cleanup();
  calls.length = 0;
});

describe("NotificationCorner", () => {
  it("Dismiss tells its host first, then dismisses the notification", () => {
    render(
      <NotificationCorner
        id="n-1"
        inToast
        onAct={() => {
          calls.push("act");
        }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(calls).toEqual(["act", "dismiss n-1"]);
  });
});
