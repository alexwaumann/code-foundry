import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConfirmationView } from "@/api/command";
import { answerConfirm, useConfirmStore } from "./confirm";

const invokeCommand = vi.hoisted(() => vi.fn());
// Each rejection is an Error carrying the confirmation the daemon would send.
class NeedsConfirm extends Error {
  constructor(readonly confirm: ConfirmationView) {
    super(confirm.message);
  }
}
vi.mock("@/api/command", async (orig) => ({
  ...(await orig<typeof import("@/api/command")>()),
  invokeCommand,
  confirmationOf: (err: unknown) => (err instanceof NeedsConfirm ? err.confirm : null),
}));
// The git-op predicates are api/gitops.test.ts's: here a marker result and a marker error.
const GIT_OP_RESULT = '{"gitop":true}';
const gitOpFailure = new Error("[rejected] main -> main (fetch first)");
vi.mock("@/api/gitops", () => ({
  isGitOpResult: (json: string) => json === GIT_OP_RESULT,
  isGitOpFailure: (err: unknown) => err === gitOpFailure,
}));
const notify = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notify", () => ({ notify, notifyProgress: vi.fn(), dismissNotice: vi.fn() }));
const { commandTitle, invokeConfirmed, runCommand, runCommandForResult, useCommandsStore } = await import("./commands");
const { onBeforeRestart } = await import("./beforeRestart");

const ctx = { activeTerminalId: "", activeThreadId: "", activeProjectId: "p1", activeWorktreePath: "/w/a", activeView: "projects", activeWorkspaceId: "" };
const first = new NeedsConfirm({ command: "worktree.delete", title: "Remove Worktree", message: "Remove worktree /w/a? This deletes files on disk." });
const second = new NeedsConfirm({
  command: "worktree.delete",
  title: "Delete Uncommitted Work",
  message: "The worktree of cf/a at /w/a has uncommitted work: 2 modified, 1 untracked.",
  args: { force: "true" },
});
const ok = { message: "removed worktree /w/a", resultJson: "" };

async function answer(message: string, yes: boolean) {
  await vi.waitFor(() => {
    expect(useConfirmStore.getState().pending?.options.text).toBe(message);
  });
  answerConfirm(yes);
}

describe("invokeConfirmed second-stage confirmation", () => {
  beforeEach(() => {
    invokeCommand.mockReset();
  });

  it("asks twice and merges the second stage's args into the confirmed re-invoke", async () => {
    invokeCommand.mockRejectedValueOnce(first).mockRejectedValueOnce(second).mockResolvedValue(ok);
    const done = invokeConfirmed("worktree.delete", { worktree: "/w/a", "delete-branch": "true" }, ctx);
    await answer(first.confirm.message, true);
    await answer(second.confirm.message, true);
    expect(await done).toEqual(ok);
    expect(invokeCommand).toHaveBeenCalledTimes(3);
    expect(invokeCommand).toHaveBeenNthCalledWith(2, "worktree.delete", ctx, { worktree: "/w/a", "delete-branch": "true" }, undefined, { confirmed: true });
    expect(invokeCommand).toHaveBeenLastCalledWith("worktree.delete", ctx, { worktree: "/w/a", "delete-branch": "true", force: "true" }, undefined, { confirmed: true });
  });

  it("makes a question with its detail the title, the detail under it; one with none stays under the command's title", async () => {
    const detailed = new NeedsConfirm({ command: "thread.remove", title: "Remove Thread", message: "Remove “Fix resize race”?", detail: "Its conversation and terminals are deleted." });
    invokeCommand.mockRejectedValueOnce(detailed).mockRejectedValueOnce(first).mockResolvedValue(ok);
    const done = invokeConfirmed("thread.remove", { thread: "s-1" }, ctx);
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).toMatchObject({ options: { title: "Remove “Fix resize race”?", text: "Its conversation and terminals are deleted.", buttons: [{ label: "Remove Thread" }] } });
    });
    answerConfirm(true);
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).toMatchObject({ options: { title: "Remove Worktree", text: first.confirm.message } });
    });
    answerConfirm(true);
    expect(await done).toEqual(ok);
  });

  it("shows the second stage under its own title", async () => {
    invokeCommand.mockRejectedValueOnce(second).mockResolvedValue(ok);
    const done = invokeConfirmed("worktree.delete", { worktree: "/w/a" }, ctx);
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).toMatchObject({ options: { title: "Delete Uncommitted Work", buttons: [{ label: "Delete Uncommitted Work" }] } });
    });
    answerConfirm(true);
    await done;
  });

  it.each([
    ["without a declined result: null", undefined, null],
    ["with a declined result: that result", { message: "Removed 1 worktree: cf/b", resultJson: "{}" }, { message: "Removed 1 worktree: cf/b", resultJson: "{}" }],
  ])("declining the second stage resolves %s, with no further invoke", async (_, declined, want) => {
    invokeCommand.mockRejectedValueOnce(new NeedsConfirm({ ...second.confirm, ...(declined ? { declined } : {}) }));
    const done = invokeConfirmed("worktree.delete", { worktree: "/w/a" }, ctx);
    await answer(second.confirm.message, false);
    expect(await done).toEqual(want);
    expect(invokeCommand).toHaveBeenCalledTimes(1);
  });

  it("rejects a second stage raised by another command (plugin.act's button)", async () => {
    invokeCommand.mockRejectedValueOnce(second);
    await expect(invokeConfirmed("plugin.act", { action: "rm" }, ctx)).rejects.toBe(second);
    expect(useConfirmStore.getState().pending).toBeNull();
  });
});

describe("invokeConfirmed before a restart", () => {
  beforeEach(() => {
    invokeCommand.mockReset();
    invokeCommand.mockResolvedValue(ok);
  });

  it.each(["app.restart", "daemon.stop"])("%s waits for what must be saved first", async (name) => {
    let save: () => void = () => undefined;
    const off = onBeforeRestart(() => new Promise<void>((r) => (save = r)));
    try {
      const done = invokeConfirmed(name, {}, ctx);
      await Promise.resolve();
      expect(invokeCommand).not.toHaveBeenCalled();
      save();
      await expect(done).resolves.toBe(ok);
      expect(invokeCommand).toHaveBeenCalledTimes(1);
    } finally {
      off();
    }
  });

  it("any other command waits for nothing", async () => {
    const off = onBeforeRestart(() => new Promise<void>(() => undefined));
    try {
      await expect(invokeConfirmed("thread.new", {}, ctx)).resolves.toBe(ok);
    } finally {
      off();
    }
  });
});

describe("invokeConfirmed bind args", () => {
  beforeEach(() => {
    invokeCommand.mockReset();
  });
  const consent = new NeedsConfirm({
    command: "plugin.enable",
    title: "Enable Plugin",
    message: "Enable Hello 0.1.0? It comes from the folder /src/hello. It can read your files and runs programs as you (bin/hello).",
    bind: { "consent-digest": "d1" },
  });

  it("asks through the command's own presenter and sends the bind args with the yes", async () => {
    await import("@/components/plugin/openConsent");
    const { AppDialogOutlet } = await import("@/components/dialog/AppDialogOutlet");
    const view = render(createElement(AppDialogOutlet));
    invokeCommand.mockRejectedValueOnce(consent).mockResolvedValue(ok);
    const done = invokeConfirmed("plugin.enable", { plugin: "hello" }, ctx);
    const dialog = await screen.findByTestId("consent-dialog");
    expect(dialog.textContent).toContain(consent.confirm.message);
    fireEvent.click(screen.getByTestId("consent-enable"));
    expect(await done).toEqual(ok);
    view.unmount();
    expect(invokeCommand).toHaveBeenLastCalledWith("plugin.enable", ctx, { plugin: "hello", "consent-digest": "d1" }, undefined, { confirmed: true });
  });

  it("does not send another command's bind args (plugin.act's button)", async () => {
    invokeCommand.mockRejectedValueOnce(consent).mockResolvedValue(ok);
    const done = invokeConfirmed("plugin.act", { key: "on" }, ctx);
    await answer(consent.confirm.message, true);
    await done;
    expect(invokeCommand).toHaveBeenLastCalledWith("plugin.act", ctx, { key: "on" }, undefined, { confirmed: true });
  });
});

describe("invokeConfirmed: a yes that narrows the call", () => {
  beforeEach(() => {
    invokeCommand.mockReset();
  });
  const asked = new NeedsConfirm({ command: "test.narrow", title: "Narrow", message: "Remove a and b?" });

  it("the command's own presenter may answer with args, which go into the confirmed call", async () => {
    const { registerConfirmPresenter } = await import("./confirm");
    const off = registerConfirmPresenter("test.narrow", () => Promise.resolve({ args: { worktree: "/w/a" } }));
    invokeCommand.mockRejectedValueOnce(asked).mockResolvedValue(ok);
    await invokeConfirmed("test.narrow", { project: "p1" }, ctx);
    off();
    expect(invokeCommand).toHaveBeenLastCalledWith("test.narrow", ctx, { project: "p1", worktree: "/w/a" }, undefined, { confirmed: true });
  });

  it("a page's question (ask) answers yes or no: args in its answer are not sent, and the command's own dialog is not used", async () => {
    const { registerConfirmPresenter } = await import("./confirm");
    const own = vi.fn(() => Promise.resolve({ args: { worktree: "/w/a" } }));
    const off = registerConfirmPresenter("test.narrow", own);
    invokeCommand.mockRejectedValueOnce(asked).mockResolvedValue(ok);
    // As a page's presenter would have to cheat to: its type only answers yes or no.
    const ask = (() => Promise.resolve({ args: { worktree: "/elsewhere" } })) as unknown as () => Promise<boolean>;
    await invokeConfirmed("test.narrow", { project: "p1" }, ctx, undefined, { ask });
    off();
    expect(own).not.toHaveBeenCalled();
    expect(invokeCommand).toHaveBeenLastCalledWith("test.narrow", ctx, { project: "p1" }, undefined, { confirmed: true });
  });
});

describe("runCommand toasts", () => {
  beforeEach(() => {
    invokeCommand.mockReset();
    notify.mockReset();
  });

  it("toasts a command's result message (what happened, as the title) and its failure", async () => {
    invokeCommand.mockResolvedValueOnce({ message: "renamed the thread", resultJson: "" });
    expect(await runCommand("thread.rename", {}, ctx)).toBe(true);
    expect(notify).toHaveBeenCalledWith({ level: "success", title: "Renamed the thread" });
    invokeCommand.mockRejectedValueOnce(new Error("no such thread"));
    expect(await runCommand("thread.rename", {}, ctx)).toBe(false);
    expect(notify).toHaveBeenCalledWith({ level: "error", title: "thread.rename failed", description: "no such thread" });
  });

  it("run from a control that shows the result (inView): no success toast, a failure still toasts", async () => {
    invokeCommand.mockResolvedValueOnce({ message: "renamed the thread", resultJson: "" });
    expect(await runCommand("thread.rename", {}, ctx, { inView: true })).toBe(true);
    expect(notify).not.toHaveBeenCalled();
    invokeCommand.mockRejectedValueOnce(new Error("no such thread"));
    expect(await runCommand("thread.rename", {}, ctx, { inView: true })).toBe(false);
    expect(notify).toHaveBeenCalledWith({ level: "error", title: "thread.rename failed", description: "no such thread" });
  });

  it("a refusal reads without the CLI's parts: the command's name and the bracket that names a command to run", async () => {
    const said: string[] = [];
    invokeCommand.mockRejectedValueOnce(new Error('space.remove: no space "sp-4otlnfj2" (`code-foundry layout get` lists them)'));
    expect(await runCommandForResult("space.remove", {}, { ctx, onError: (m) => said.push(m) })).toBeNull();
    expect(said).toEqual(['No space "sp-4otlnfj2"']);
    expect(notify).toHaveBeenCalledWith({ level: "error", title: "space.remove failed", description: 'No space "sp-4otlnfj2"' });
  });

  it.each(["file.open-in", "url.open", "terminal.new", "thread.interrupt"])("%s shows itself: no success toast from anywhere", async (name) => {
    invokeCommand.mockResolvedValueOnce({ message: "revealed /w/a", resultJson: "" });
    expect(await runCommand(name, {}, ctx)).toBe(true);
    expect(notify).not.toHaveBeenCalled();
  });

  it("leaves a git op's result and failure to the op's own toast (stores/gitops.tsx)", async () => {
    invokeCommand.mockResolvedValueOnce({ message: "pushed main to origin", resultJson: GIT_OP_RESULT });
    expect(await runCommand("git.push", {}, ctx)).toBe(true);
    invokeCommand.mockRejectedValueOnce(gitOpFailure);
    expect(await runCommand("git.push", {}, ctx)).toBe(false);
    expect(notify).not.toHaveBeenCalled();
  });
});

describe("commandSuccessNotice", () => {
  it.each([
    // [what, message, want]
    ["a short message is the title, its first letter raised", "approved #5", { title: "Approved #5" }],
    ["a full stop goes", "Forgot 2 preferences.", { title: "Forgot 2 preferences" }],
    ["one already capitalised stays", "Requested a review from ana on #5", { title: "Requested a review from ana on #5" }],
    ["a long one goes under the command's title", `thread ${"x".repeat(70)} runs in /w/a`, { title: "Set Model", description: `thread ${"x".repeat(70)} runs in /w/a` }],
    ["more than one line goes under the command's title", "line one\nline two", { title: "Set Model", description: "line one\nline two" }],
  ])("%s", async (_what, message, want) => {
    const { commandSuccessNotice } = await import("./commands");
    expect(commandSuccessNotice("Set Model", message)).toEqual(want);
  });
});

// A plugin's button whose author wrote yes on it (docs of command.Yes).
describe("yes up front", () => {
  beforeEach(() => {
    invokeCommand.mockReset();
  });

  it("goes with the call in place of a question, and leaves the second stage and the window's own guards", async () => {
    const { registerCommandGuard } = await import("./commandGuards");
    const { runCommandForResult } = await import("./commands");
    const run = () => runCommandForResult("worktree.delete", { worktree: "/w/a" }, { ctx, yes: true, quiet: true });
    invokeCommand.mockResolvedValue(ok);
    await expect(run()).resolves.toEqual(ok);
    expect(invokeCommand).toHaveBeenCalledExactlyOnceWith("worktree.delete", ctx, { worktree: "/w/a" }, undefined, { confirmed: false, yes: true });
    expect(useConfirmStore.getState().pending).toBeNull();

    invokeCommand.mockReset();
    invokeCommand.mockRejectedValueOnce(second).mockResolvedValue(ok);
    const done = run();
    await answer(second.confirm.message, true);
    await expect(done).resolves.toEqual(ok);
    expect(invokeCommand).toHaveBeenLastCalledWith("worktree.delete", ctx, { worktree: "/w/a", force: "true" }, undefined, { confirmed: true, yes: true });

    invokeCommand.mockReset();
    const stop = registerCommandGuard("worktree.delete", () => Promise.resolve(false));
    await expect(run()).resolves.toBeNull();
    expect(invokeCommand).not.toHaveBeenCalled();
    stop();
  });
});

describe("command guards", () => {
  beforeEach(() => {
    invokeCommand.mockReset();
  });

  it("a guard that says no stops the app's own call before the daemon sees it; a plugin's call is not guarded", async () => {
    const { registerCommandGuard } = await import("./commandGuards");
    const { runCommandForResult } = await import("./commands");
    const guard = vi.fn(() => Promise.resolve(false));
    const stop = registerCommandGuard("thread.archive", guard);
    invokeCommand.mockResolvedValue(ok);
    await expect(runCommand("thread.archive", { archived: "true" }, ctx)).resolves.toBe(false);
    expect(guard).toHaveBeenCalledWith({ archived: "true" }, ctx);
    expect(invokeCommand).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    await expect(runCommandForResult("thread.archive", {}, { ctx, caller: "a plugin" })).resolves.toEqual(ok);
    expect(guard).toHaveBeenCalledTimes(1);
    guard.mockResolvedValue(true);
    await expect(runCommand("thread.archive", { archived: "true" }, ctx)).resolves.toBe(true);
    stop();
  });
});

it("a call goes by the title of the row that says most about it", () => {
  const cmd = (title: string, given?: Record<string, string>) => ({ name: "pane.focus", title, ...(given && { call: title, given }), description: "", category: "Layout", args: [], keybindings: [], available: true });
  useCommandsStore.setState({ commands: [cmd("Focus Pane"), cmd("Focus Left", { direction: "left" }), cmd("Focus Left Here", { direction: "left", focus: "true" })] });
  expect(commandTitle("pane.focus")).toBe("Focus Pane");
  expect(commandTitle("pane.focus", { pane: "p-1" })).toBe("Focus Pane");
  expect(commandTitle("pane.focus", { direction: "left" })).toBe("Focus Left");
  expect(commandTitle("pane.focus", { direction: "left", focus: "true" })).toBe("Focus Left Here");
  expect(commandTitle("pane.none")).toBe("pane.none");
});
