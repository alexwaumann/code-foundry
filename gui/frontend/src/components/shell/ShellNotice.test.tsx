import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { create } from "@bufbuild/protobuf";
import { LayoutSchema } from "@/gen/codefoundry/v1/layout_pb";
import { toLayoutView, type LayoutView } from "@/api/layout";
import { applyLayoutEvent, resetLayout, useLayoutStore } from "@/stores/layout";
import { layoutOf, pane, space, tab } from "@/test/shellLayout";
import { useHealthStore } from "@/stores/health";
import { LAYOUT_OVERDUE_MS, NEWER_LAYOUT_TEXT, NewerLayoutLine, ShellNotice } from "./ShellNotice";

const runCommand = vi.hoisted(() => vi.fn<(name: string) => Promise<boolean>>());
vi.mock("@/stores/commands", async (orig) => ({ ...(await orig<typeof import("@/stores/commands")>()), runCommand }));

const NEWER = ['space sp-a: tab t-9 of kind "notebook"'];

function snapshot(l: LayoutView): void {
  act(() => {
    applyLayoutEvent({ kind: "snapshot", rev: l.rev, layout: l, clientId: "" });
  });
}

afterEach(() => {
  cleanup();
  resetLayout();
  useHealthStore.setState({ status: "connecting" });
  runCommand.mockReset();
  vi.useRealTimers();
});

describe("the no-layout notice", () => {
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  const health = (status: "connecting" | "ok" | "error") => {
    act(() => {
      useHealthStore.setState({ status });
    });
  };
  const waiting = "Waiting for the daemon to send this window's layout…";

  it("waits for a daemon that is starting or away, however long that takes", async () => {
    vi.useFakeTimers();
    render(<ShellNotice />);
    await wait(10 * LAYOUT_OVERDUE_MS);
    expect(screen.getByTestId("shell-notice").textContent).toBe(waiting);
    // It answered for a moment: the time starts again with the next answer.
    health("ok");
    await wait(LAYOUT_OVERDUE_MS - 1);
    health("error");
    await wait(LAYOUT_OVERDUE_MS);
    health("ok");
    await wait(LAYOUT_OVERDUE_MS - 1);
    expect(screen.getByTestId("shell-notice").textContent).toBe(waiting);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says so and offers the restart once the daemon has answered for a while without sending one", async () => {
    vi.useFakeTimers();
    render(<ShellNotice />);
    health("ok");
    await wait(LAYOUT_OVERDUE_MS);
    expect(screen.getByRole("heading").textContent).toBe("The daemon has not sent this window's layout");
    expect(screen.queryByText(waiting)).toBeNull();

    // Declined or failed (which is toasted): the button is back.
    runCommand.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole("button", { name: "Restart now" }));
    expect(runCommand).toHaveBeenCalledWith("app.restart");
    expect(screen.getByRole("button", { name: "Restarting…" }).hasAttribute("disabled")).toBe(true);
    await wait(0);
    expect(screen.getByRole("button", { name: "Restart now" }).hasAttribute("disabled")).toBe(false);

    runCommand.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByRole("button", { name: "Restart now" }));
    await wait(0);
    expect(screen.getByRole("button", { name: "Restarting…" }).hasAttribute("disabled")).toBe(true);
    // The daemon went away for it: waiting again.
    health("error");
    expect(screen.getByTestId("shell-notice").textContent).toBe(waiting);
  });
});

it("a daemon that daemon.stop left off: says so, with Start, and does not wait for it", () => {
  useHealthStore.setState({ status: "error", error: "connect to daemon: the daemon was stopped; `code-foundry daemon start` starts it" });
  render(<ShellNotice />);
  expect(screen.getByRole("heading").textContent).toBe("The daemon is stopped");
  expect(screen.getByTestId("start-daemon").textContent).toBe("Start the daemon");
  expect(screen.queryByText("Waiting for the daemon to send this window's layout…")).toBeNull();
});

describe("the newer build's layout line", () => {
  it("reads Layout.newer from the daemon", () => {
    expect(toLayoutView(create(LayoutSchema, { newer: NEWER })).newer).toEqual(NEWER);
    expect(toLayoutView(create(LayoutSchema, {})).newer).toEqual([]);
  });

  it("says once, quietly, that changes are not saved, for as long as the daemon says so", () => {
    const l = layoutOf([space(pane("p-1", [tab("t-1", "prs")]), "p-1")], 3);
    render(<NewerLayoutLine />);
    snapshot(l);
    expect(screen.queryByTestId("shell-newer-layout")).toBeNull();

    snapshot({ ...l, rev: 4, newer: NEWER });
    const line = screen.getByTestId("shell-newer-layout");
    expect(line.textContent).toBe(NEWER_LAYOUT_TEXT);
    expect(line.getAttribute("role")).toBe("status");
    // A status line, never a dialog or a button to press.
    expect(line.querySelector("button")).toBeNull();

    // A delta never carries it: the daemon decided it at load, and it stays.
    act(() => {
      applyLayoutEvent({
        kind: "delta",
        rev: 5,
        delta: { spaces: [], removedSpaceIds: [], spaceOrder: ["sp-a"], currentSpaceId: "sp-a", defaultSpaceId: "sp-a", threads: [], removedThreadIds: [] },
        clientId: "",
        keyboardTab: "",
      });
    });
    expect(useLayoutStore.getState()).toMatchObject({ rev: 5, newerBuild: true });
    expect(screen.getByTestId("shell-newer-layout")).toBeTruthy();

    // A daemon that loads a layout of its own build (after an update) sends a snapshot without it.
    snapshot({ ...l, rev: 1 });
    expect(screen.queryByTestId("shell-newer-layout")).toBeNull();
  });
});
