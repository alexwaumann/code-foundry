import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { framedResources } from "@/components/files/framedResources";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConfirmationView } from "@/api/command";
import type { ThreadView } from "@/api/threads";
import { ConfirmDialog } from "@/components/confirm/ConfirmDialog";
import { answerConfirm, useConfirmStore } from "./confirm";
import { useThreadsStore } from "./threads";

const invokeCommand = vi.hoisted(() => vi.fn());
class NeedsConfirm extends Error {
  constructor(readonly confirm: ConfirmationView) {
    super(confirm.message);
  }
}
vi.mock("@/api/command", async (orig) => ({
  ...(await orig<typeof import("@/api/command")>()),
  invokeCommand,
  listCommands: () => Promise.resolve([]),
  confirmationOf: (err: unknown) => (err instanceof NeedsConfirm ? err.confirm : null),
}));
const { createBridgeHost } = await import("./bridgeHost");

/**
 * The daemon's answer to a page's call of a command that asks everybody (Command.Confirm): a
 * plugin's command with a confirm in its manifest, since the app's own actions are cf.invoke's.
 */
const verb = "plugin.deploy.ship";
const question = "Ship build 42 to production?";
const ask = new NeedsConfirm({ command: verb, title: "Ship", message: question, confirmLabel: "Ship" });
const args = { build: "42" };
const confirmedCalls = () => invokeCommand.mock.calls.filter((c) => (c[4] as { confirmed?: boolean } | undefined)?.confirmed);

beforeEach(() => {
  invokeCommand.mockReset();
  invokeCommand.mockImplementation((_n: string, _c: unknown, _a: unknown, _conn: unknown, opts?: { confirmed?: boolean }) =>
    opts?.confirmed ? Promise.resolve({ message: "shipped 42", resultJson: "" }) : Promise.reject(ask),
  );
  useThreadsStore.setState({ byId: { "t-1": { id: "t-1", name: "Fix stale badge", projectId: "", worktreePath: "", workspaceId: "" } as ThreadView }, order: ["t-1"] });
});

afterEach(() => {
  answerConfirm(false);
  cleanup();
});

function page(callArgs: Record<string, string> = args) {
  const posts: Record<string, unknown>[] = [];
  const h = createBridgeHost({ page: { kind: "trusted", path: "/board.html", thread: "t-1" }, pageName: "board.html", resources: framedResources, userPresent: () => true, post: (m) => posts.push(m as unknown as Record<string, unknown>) });
  h.receive({ cf: 1, type: "cf:run", id: "a", verb, args: callArgs });
  return posts;
}

describe("a page's call of a command that asks", () => {
  it("shows the command's own words and button, and who asks; nothing runs before the yes", async () => {
    render(<ConfirmDialog />);
    const posts = page();
    const dialog = await screen.findByTestId("confirm-dialog");
    expect(dialog.textContent).toContain(question);
    expect(screen.getByTestId("confirm-caller").textContent).toBe("Asked by a page");
    expect(screen.getByTestId("confirm-caller-detail").textContent).toBe('Page "board.html" in thread "Fix stale badge"');
    const ok = screen.getByTestId<HTMLButtonElement>("confirm-ok");
    expect(ok.textContent).toBe("Ship");
    expect(confirmedCalls()).toEqual([]);
    await vi.waitFor(
      () => {
        expect(ok.disabled).toBe(false);
      });
    fireEvent.click(ok);
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ type: "cf:result", id: "a", result: { ok: true, message: "shipped 42" } });
    });
    expect(confirmedCalls()).toHaveLength(1);
    expect(confirmedCalls()[0]?.slice(0, 3)).toEqual([verb, expect.objectContaining({ origin: "page", activeView: "" }), args]);
  });

  // The host's check is that the user is in the page, which a page's own timer also passes, so
  // the question can come up under their hands: it is the guarded one every time.
  it("always reaches the guarded dialog: Cancel focused, the yes off, nothing run", async () => {
    render(<ConfirmDialog />);
    page();
    await screen.findByTestId("confirm-dialog");
    expect(useConfirmStore.getState().pending?.guarded).toBe(true);
    expect(document.activeElement).toBe(screen.getByTestId("confirm-cancel"));
    expect(screen.getByTestId<HTMLButtonElement>("confirm-ok").disabled).toBe(true);
    expect(confirmedCalls()).toEqual([]);
  });

  it("tells the page its clock stops while the user reads", async () => {
    render(<ConfirmDialog />);
    const posts = page();
    await screen.findByTestId("confirm-dialog");
    expect(posts).toContainEqual({ type: "cf:pending", id: "a", reason: "confirm" });
  });

  it("is declined on Cancel and never sent confirmed", async () => {
    render(<ConfirmDialog />);
    const posts = page();
    fireEvent.click(await screen.findByTestId("confirm-cancel"));
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ type: "cf:result", id: "a", result: { ok: false, code: "declined" } });
    });
    expect(invokeCommand).toHaveBeenCalledTimes(1);
  });

  it("cannot answer for the user: an arg named confirmed or yes stays an arg", async () => {
    render(<ConfirmDialog />);
    const sent = { ...args, confirmed: "true", yes: "true" };
    page(sent);
    await screen.findByTestId("confirm-dialog");
    expect(invokeCommand.mock.calls[0]?.[2]).toEqual(sent);
    expect(confirmedCalls()).toEqual([]);
  });

  it("runs a command that asks nothing without a dialog", async () => {
    invokeCommand.mockResolvedValue({ message: "pushed", resultJson: "" });
    render(<ConfirmDialog />);
    const posts = page();
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ type: "cf:result", id: "a", result: { ok: true, message: "pushed" } });
    });
    expect(screen.queryByTestId("confirm-dialog")).toBeNull();
    expect(invokeCommand).toHaveBeenCalledTimes(1);
  });
});
