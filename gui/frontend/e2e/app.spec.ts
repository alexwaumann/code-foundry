import { expect, test, type Page } from "@playwright/test";
import { CF, expectTerminalText, invocations, invokeAs, openApp, openStreams, resetMock, row, threadPrompt, writes } from "./fixtures";
import { openShellApp, paneNode, paneShowing, rowNode, seedLayout, threadTab } from "./shell";
import { inXterm, keyboardIn, openQuick, quickHost, tabHost, terminalTab, terminalTabs } from "./shell-terminals";

test.beforeEach(async () => {
  await resetMock();
});

test("selecting a thread shows its conversation; switching watches the other one instead", async ({ page }) => {
  await openApp(page);
  // A click on a row opens its thread's tab in the focused pane (s-2 waits on the user: its row opens its popup).
  await row(page, "s:s-1").click();
  const pane = page.getByTestId("thread-pane");
  await expect(pane).toHaveAttribute("data-thread-id", "s-1");
  await expect(pane.getByTestId("thread-user").first()).toContainText("Refactor the sidebar tree into a virtualized list.");
  // The prompt takes the keyboard.
  await expect(pane.getByTestId("thread-composer").getByTestId("composer-input")).toBeFocused();

  // The other thread's tab opens in the same pane, over s-1's: only the shown one is watched.
  await row(page, "s:s-3").click();
  await expect(pane).toHaveAttribute("data-thread-id", "s-3");
  await expect(pane.getByTestId("thread-user").first()).toContainText("Fix the resize race in the terminal actor.");
  await expect(pane).not.toContainText("Refactor the sidebar tree");
  await expect(pane.getByTestId("thread-composer").getByTestId("composer-input")).toBeFocused();
  await expect.poll(async () => (await openStreams())["ThreadService/WatchThread"] ?? 0).toBe(1);
});

test("keystrokes are written to the attached terminal in order", async ({ page }) => {
  await openApp(page);
  // s-1's quick terminal (cmd+j opens it with the keyboard in it).
  await row(page, "s:s-1").click();
  await expect(threadPrompt(page)).toBeFocused();
  const id = await openQuick(page);
  await page.keyboard.type("echo hi");
  await page.keyboard.press("Enter");
  // zsh's echo prints its words on a line of their own.
  await expectTerminalText(page, /^hi\s*$/m);
  const sent = (await writes()).filter((w) => w.id === id).map((w) => w.data).join("");
  expect(sent).toBe("echo hi\r");
});

// A shell that exits: the exit overlay (components/terminal/TerminalHost's); a terminal tab whose
// terminal is gone closes (the daemon's glue).

/** s-1's tab beside a pane holding its shell's terminal tab (t-s1-shell), with the keyboard in the shell. */
async function s1ShellTab(page: Page): Promise<void> {
  await seedLayout(rowNode([paneNode("p-1", [threadTab("s-1")]), paneNode("p-2", [terminalTab("t-sh", "t-s1-shell", "s-1")])], [0.55, 0.45]), "p-2");
  await openShellApp(page);
  await expect(tabHost(page)).toHaveAttribute("data-attach-phase", "live");
  await tabHost(page).locator(".xterm-screen").click();
  await expect.poll(() => inXterm(page)).toBe(true);
}

// What the palette lists for its context (thread.new by its picker, terminal ones with a shell, no
// NoPalette verb) and the rows' chords: src/components/palette/CommandPalette.commands.test.tsx.
test("cmd+k reaches the app from a focused terminal tab", async ({ page }) => {
  await s1ShellTab(page);
  await page.keyboard.press("Meta+k");
  await expect(page.getByTestId("palette")).toBeVisible();
  // The chord is the app's: nothing reached the shell.
  expect((await writes()).filter((w) => w.id === "t-s1-shell")).toEqual([]);
});

test("cmd+k reaches the app from a focused shell, and the palette lists for that shell", async ({ page }) => {
  await s1ShellTab(page);
  await page.keyboard.press("Meta+k");
  await expect(page.getByTestId("palette").locator('[data-command="terminal.remove"]')).toBeVisible();
});

test("invoking a command sends the current context: a thread's", async ({ page }) => {
  await openApp(page);
  // The thread itself (the keyboard in its prompt): its id and worktree, no terminal.
  await row(page, "s:s-1").click();
  await expect(threadPrompt(page)).toBeFocused();
  await page.keyboard.press("Meta+k");
  await page.keyboard.type("open settings file");
  await page.keyboard.press("Enter");
  // The window's own reads (the chips' file.infer) are invocations too, and may come after it.
  const opened = async () => (await invocations()).findLast((i) => i.name === "file.open-in");
  await expect.poll(opened).toBeTruthy();
  expect((await opened())?.context).toEqual({
    activeTerminalId: "",
    activeThreadId: "s-1",
    activeProjectId: "repo-cf",
    activeWorktreePath: CF,
    activeView: "thread",
    activeWorkspaceId: "",
    activePullRequest: "",
  });
});

test("invoking a command sends the current context", async ({ page }) => {
  // The keyboard in s-1's shell's tab: the shell is the active terminal, the thread its owner.
  await s1ShellTab(page);
  await page.keyboard.press("Meta+k");
  await page.keyboard.type("close term");
  await page.keyboard.press("Enter");
  // terminal.remove closes a shell without asking: its tab goes.
  await expect(terminalTabs(page)).toHaveCount(0);
  // The window's own reads (action.list) are invocations too, and may come after it.
  const last = (await invocations()).findLast((i) => i.name === "terminal.remove");
  expect(last?.context).toMatchObject({ activeTerminalId: "t-s1-shell", activeThreadId: "s-1", activeProjectId: "repo-cf", activeWorktreePath: CF });
});

// The arg prompt, the args and context sent, and an enum's values: CommandPalette.commands.test.tsx.
// The window ignores the FocusTerminal intent (src/stores/intents.test.ts): terminal.open's layout commit shows the tab.
// Where its tab goes is the daemon's placement (internal/layout place.go; threads open as Panes on a
// new home): left here, that the commits reach the window and the tab shown takes the focus.
test("terminal.open: a worktree's shell opens in a pane of its own, a thread's joins it when there is no room for another", async ({ page }) => {
  await openApp(page);
  await row(page, "s:s-1").click();
  await expect(page.getByTestId("thread-pane")).toHaveAttribute("data-thread-id", "s-1");
  // A worktree's shell (no thread): a new pane beside the thread's, shown.
  expect((await invokeAs("", "terminal.open", { terminal: "t-top" })).ok).toBe(true);
  const top = page.locator('[data-testid="shell-pane"]').filter({ has: page.locator('[data-testid="shell-tab"][data-kind="terminal"][data-active]') });
  await expect(top.getByTestId("shell-terminal-host")).toHaveAttribute("data-terminal-id", "t-top");
  await expect(top.getByTestId("shell-terminal-host")).toHaveAttribute("data-attach-phase", "live");
  await expectTerminalText(page, "PID USER");
  await expect(page.getByTestId("shell-pane")).toHaveCount(2);
  const shellPane = (await paneShowing(page, "terminal").getAttribute("data-pane-id")) ?? "";
  // A thread's shell: linked to it; with no room for a third pane it joins the shell's, which keeps the focus.
  expect((await invokeAs("", "terminal.open", { terminal: "t-s1-shell" })).ok).toBe(true);
  const own = page.locator('[data-testid="shell-pane"][data-focused]');
  await expect(own.locator('[data-testid="shell-tab"][data-kind="terminal"][data-active]')).toHaveCount(1);
  await expect(own.getByTestId("shell-terminal-host")).toHaveAttribute("data-terminal-id", "t-s1-shell");
  await expect(own.getByTestId("shell-linked-row")).toContainText("Refactor sidebar tree");
  expect(await own.getAttribute("data-pane-id")).toBe(shellPane);
  await expect(page.getByTestId("shell-pane")).toHaveCount(2);
});

test("FocusTerminal intent: the shell's tab takes the keyboard", async ({ page }) => {
  await openApp(page);
  await row(page, "s:s-1").click();
  await expect(threadPrompt(page)).toBeFocused();
  expect((await invokeAs("", "terminal.open", { terminal: "t-s1-shell" })).ok).toBe(true);
  await expect(tabHost(page)).toHaveAttribute("data-attach-phase", "live");
  await expect.poll(() => keyboardIn(page, "shell-terminal-host")).toBe(true);
});

// The OpenPalette and Notify intents: CommandPalette.commands.test.tsx.

test("WebGL context loss falls back to the DOM renderer", async ({ page, browserName }) => {
  await openApp(page);
  // s-1's quick terminal: the only terminal host.
  await row(page, "s:s-1").click();
  await expect(threadPrompt(page)).toBeFocused();
  await openQuick(page);
  const host = quickHost(page);
  const kind = await host.getAttribute("data-renderer");
  test.info().annotations.push({ type: "renderer", description: `${browserName}: ${kind ?? "?"}` });
  if (kind === "webgl") {
    const lost = await page.evaluate(() => {
      // The WebGL canvas; .xterm-link-layer is a 2D canvas.
      const canvas = document.querySelector<HTMLCanvasElement>("[data-terminal-host] .xterm-screen canvas:not(.xterm-link-layer)");
      const gl = canvas?.getContext("webgl2");
      const ext = gl?.getExtension("WEBGL_lose_context");
      ext?.loseContext();
      return Boolean(ext);
    });
    expect(lost).toBe(true);
    await expect(host).toHaveAttribute("data-renderer", "dom");
  }
  // The DOM renderer draws text into .xterm-rows.
  await expect(host.locator(".xterm-rows")).toContainText("Last login");
});
