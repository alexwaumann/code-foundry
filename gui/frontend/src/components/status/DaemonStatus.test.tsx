import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const start = vi.hoisted(() => vi.fn<() => Promise<void>>());
vi.mock("@/api/endpoint", async (orig) => ({ ...(await orig<typeof import("@/api/endpoint")>()), startStoppedDaemon: start }));

const { TooltipProvider } = await import("@/components/ui/tooltip");
const { useHealthStore } = await import("@/stores/health");
const { DaemonStatus } = await import("./DaemonStatus");

/**
 * The daemon in the sidebar's status row once `daemon.stop` left it off: no client starts it
 * by itself, so the row has a Start button where the version was. The host's error is what
 * says so (internal/client ErrDaemonStopped); an unreachable daemon has no button.
 */

const STOPPED = "connect to daemon: the daemon was stopped; `code-foundry daemon start` starts it";
const refresh = vi.fn(() => Promise.resolve());

beforeEach(() => {
  start.mockReset().mockResolvedValue(undefined);
  refresh.mockClear();
  useHealthStore.setState({ status: "error", health: { pid: 7, version: "v1.0.0", uptimeSeconds: 5 }, error: STOPPED, refresh });
});
afterEach(cleanup);

const view = (dotOnly = false) =>
  render(
    <TooltipProvider>
      <DaemonStatus dotOnly={dotOnly} />
    </TooltipProvider>,
  );

it("a stopped daemon: Start instead of the version, which starts it and checks again", async () => {
  view();
  expect(screen.queryByTestId("version")).toBeNull();
  expect(screen.getByTestId("daemon-status").getAttribute("aria-label")).toContain("daemon stopped");
  const button = screen.getByTestId("start-daemon");
  expect(button.textContent).toBe("Start daemon");
  await act(async () => {
    fireEvent.click(button);
    await Promise.resolve();
  });
  expect(start).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalledTimes(1);
});

it("a start that fails says why beside the button", async () => {
  start.mockRejectedValue(new Error("code-foundry not found"));
  view();
  await act(async () => {
    fireEvent.click(screen.getByTestId("start-daemon"));
    await Promise.resolve();
  });
  expect(screen.getByRole("alert").textContent).toBe("code-foundry not found");
  expect(refresh).not.toHaveBeenCalled();
});

it.each([
  ["an unreachable daemon", "Code Foundry's daemon is not reachable", false],
  ["the rail", STOPPED, true],
] as const)("%s has no button", (_, error, dotOnly) => {
  useHealthStore.setState({ error });
  view(dotOnly);
  expect(screen.queryByTestId("start-daemon")).toBeNull();
});
