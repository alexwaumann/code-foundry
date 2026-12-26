import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { framedResources } from "@/components/page/framedResources";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PageActView } from "@/api/pageAct";
import type { ThreadView } from "@/api/threads";
import { ConfirmDialog } from "@/components/confirm/ConfirmDialog";
import { answerConfirm, useConfirmStore } from "./confirm";
import { useThreadsStore } from "./threads";

vi.mock("@/api/command", async (orig) => ({
  ...(await orig<typeof import("@/api/command")>()),
  listCommands: () => Promise.resolve([]),
}));
const acts = vi.hoisted(() => ({ act: vi.fn(), answer: vi.fn() }));
vi.mock("@/api/pageAct", async orig => ({ ...(await orig<typeof import("@/api/pageAct")>()), actPage: acts.act, answerPage: acts.answer }));
const { createBridgeHost } = await import("./bridgeHost");

/**
 * The daemon's question before a page's act of a command that asks everybody (Command.Confirm): a
 * plugin's command with a confirm in its manifest, since the app's own actions are cf.invoke's.
 */
const verb = "plugin.deploy.ship";
const question = "Ship build 42 to production?";
const asked: PageActView = { asked: { id: "pq-1", caller: "Page \"board.html\"", title: "Ship", message: question, label: "Ship", tone: "", expiresAtMs: Date.now() + 120_000 } };
const args = { build: "42" };
/** The yeses the window gave the daemon: only those run the command. */
const answers = () => acts.answer.mock.calls as [unknown, string, boolean][];
const yeses = () => answers().filter((c) => c[2]);

beforeEach(() => {
  acts.act.mockReset();
  acts.answer.mockReset();
  acts.act.mockResolvedValue({ asked: { ...asked.asked, expiresAtMs: Date.now() + 120_000 } });
  acts.answer.mockImplementation((_p: unknown, _id: string, allow: boolean) => Promise.resolve({ asked: null, message: allow ? "shipped 42" : "", resultJson: "", exitCode: 0 }));
  useThreadsStore.setState({ byId: { "t-1": { id: "t-1", name: "Fix stale badge", projectId: "", worktreePath: "", workspaceId: "" } as ThreadView }, order: ["t-1"] });
});

afterEach(() => {
  answerConfirm(false);
  cleanup();
});

function page(callArgs: Record<string, string> = args) {
  const posts: Record<string, unknown>[] = [];
  const h = createBridgeHost({ page: { kind: "trusted", path: "/board.html", thread: "t-1" }, pageName: "board.html", resources: framedResources, userPresent: () => true, press: () => null, sight: () => "shown" as const, post: (m) => posts.push(m as unknown as Record<string, unknown>) });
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
    expect(yeses()).toEqual([]);
    await vi.waitFor(
      () => {
        expect(ok.disabled).toBe(false);
      });
    fireEvent.click(ok);
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ type: "cf:result", id: "a", result: { ok: true, message: "shipped 42" } });
    });
    expect(acts.act.mock.calls[0]?.slice(1, 3)).toEqual([verb, JSON.stringify(args)]);
    expect(yeses().map((c) => c[1])).toEqual(["pq-1"]);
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
    expect(yeses()).toEqual([]);
  });

  it("tells the page its clock stops while the user reads", async () => {
    render(<ConfirmDialog />);
    const posts = page();
    await screen.findByTestId("confirm-dialog");
    expect(posts).toContainEqual({ type: "cf:pending", id: "a", reason: "confirm" });
  });

  it("is declined on Cancel, and the daemon told no", async () => {
    render(<ConfirmDialog />);
    const posts = page();
    fireEvent.click(await screen.findByTestId("confirm-cancel"));
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ type: "cf:result", id: "a", result: { ok: false, code: "declined" } });
    });
    expect(answers().map((c) => [c[1], c[2]])).toEqual([["pq-1", false]]);
  });

  it("cannot answer for the user: an arg named confirmed or yes stays an arg", async () => {
    render(<ConfirmDialog />);
    const sent = { ...args, confirmed: "true", yes: "true" };
    page(sent);
    await screen.findByTestId("confirm-dialog");
    expect(acts.act.mock.calls[0]?.[2]).toBe(JSON.stringify(sent));
    expect(acts.act.mock.calls[0]?.[3]).toMatchObject({ yes: false });
    expect(yeses()).toEqual([]);
  });

  it("runs a command that asks nothing without a dialog", async () => {
    acts.act.mockResolvedValue({ asked: null, message: "pushed", resultJson: "", exitCode: 0 });
    render(<ConfirmDialog />);
    const posts = page();
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ type: "cf:result", id: "a", result: { ok: true, message: "pushed" } });
    });
    expect(screen.queryByTestId("confirm-dialog")).toBeNull();
    expect(acts.act).toHaveBeenCalledTimes(1);
  });
});
