import { expect, test, type Page } from "@playwright/test";
import { expectTerminalText, infoCardOff, mockPost, mockUrl, openApp, resetMock } from "./fixtures";
import { openRowThread, threadPaneOf } from "./shell-threads";

/**
 * A request of the app's own (mock/requests.ts): screenshots only. What the card says and does
 * is tested in components/thread/PendingPrompt.test.tsx and components/needs/NeedsCard.test.tsx,
 * what the daemon asks in internal/command and internal/store/request. SHOTS=<dir> saves, in
 * both schemes (WebKit, 1280x800 at 2x): the card on the thread that asked, its confirm step for
 * "Allow in this thread", the card under Needs you (on hover and in the popup), a worker's
 * request on its lead, the rows after a yes and a no, and a request to read the user's terminal
 * (sketch r2) with its confirm step, and before: what a thread out of the sandbox gets, the text
 * without a card, as every thread did until reads asked. Then the cards for what speaks for the
 * user (FOR_USER) and for what runs new code or an old command line (CLOSE_GAPS), with a remove of
 * more threads than the user's own question lists and a new thread's prompt under Needs you.
 */

/** A new thread's first message, longer than the hover card shows. */
const PROMPT = "Fix the flaky resize test in e2e/shell-resize.spec.ts.\nRun it ten times before you say it is fixed.\nSay what raced, and fix that rather than a timeout.\nThen open a pull request.";

const RUN = "brew install jq";
const REASON = "to read the JSON that the build prints";

/** Thread `id`'s own CLI asks to run `run` (POST /__mock/request). */
async function ask(id: string, run: string, reason = REASON): Promise<void> {
  await mockPost(`request?thread=${id}&command=terminal.new&run=${encodeURIComponent(run)}&reason=${encodeURIComponent(reason)}`);
}

/** The user's shell where a release failed, and thread `id`'s own CLI reads it (terminal.text). */
async function askToRead(id: string): Promise<void> {
  const res = await fetch(`${mockUrl}/__mock/terminal/print?id=t-s1-shell`, { method: "POST", body: "make release\r\ngo build ./...\r\nrelease: tag v1.0.0 already exists\r\n" });
  expect(res.ok).toBe(true);
  await mockPost("terminal/facts?id=t-s1-shell&lastCommand=make%20release");
  await call(id, "terminal.text", { terminal: "t-s1-shell" }, "To see why the release you started has failed.");
}

/** Thread `id`'s own CLI calls `command` with `args` (POST /__mock/request; arg.thread for its thread arg). */
async function call(id: string, command: string, args: Record<string, string>, reason: string): Promise<void> {
  const own = Object.fromEntries(Object.entries(args).map(([k, v]) => [k === "thread" ? "arg.thread" : k, v]));
  await mockPost(`request?${new URLSearchParams({ thread: id, command, ...own, reason }).toString()}`);
}

/** The installs and links that ask (mock/pluginAsks.ts), each with the title its card has. */
const INSTALLS = [
  { name: "install", command: "plugin.install", args: { ref: "octo-tools/deps-radar@v1.1.0", enable: "true" }, reason: "to flag the advisory in the new dependency", title: "Install the plugin octo-tools/deps-radar@v1.1.0?" },
  { name: "enable", command: "plugin.enable", args: { plugin: "acme-data" }, reason: "to query the warehouse for the report", title: "Enable the plugin Acme Data 1.2.0?" },
  { name: "dev-build", command: "plugin.install", args: { ref: "/Users/dev/src/code-foundry/plugins/examples/hello", enable: "true", watch: "true" }, reason: "to rebuild the plugin as I change it", title: "Run the build of the plugin Hello 0.1.0 outside the sandbox?" },
  { name: "skill", command: "skill.install", args: { skill: "dbt-model" }, reason: "to scaffold the model the right way", title: "Install the skill dbt-model?" },
] as const;

/** Unsaved text in a File tab, which a restart or a stop loses. */
const UNSAVED = `unsaved?path=${encodeURIComponent("/Users/dev/src/code-foundry/internal/daemon/daemon.go")}&text=draft`;

/** A new thread's call that names where it runs, its model and a file. */
const NEW_THREAD = { prompt: PROMPT, "new-worktree": "true", model: "claude-sonnet-5-5[1m]", effort: "high", attachments: "/Users/dev/Desktop/resize-glitch.png" };

/**
 * What asks for the user (internal/command asks_user.go, asks_settings.go, asks_thread.go): what
 * removes or stops something of theirs, in every thread; a setting that names a program; a looser
 * permission mode. Each with what sets it up and the title of its card.
 */
const FOR_USER = [
  { name: "remove-thread", setup: ["sandbox?thread=s-3&on=false"], command: "thread.remove", args: { thread: "s-4" }, reason: "the flaky test is fixed on main", title: "Remove thread Investigate flaky e2e?" },
  { name: "restart", setup: [UNSAVED], command: "app.restart", args: {}, reason: "to load the plugin I just built", title: "Restart Code Foundry" },
  { name: "stop", setup: [UNSAVED], command: "daemon.stop", args: {}, reason: "to free the port for the old build", title: "Stop the daemon" },
  { name: "setting", setup: [], command: "settings.set", args: { key: "gitops.editor_command", value: "code --wait" }, reason: "so that Open in Editor opens VS Code", title: "Change the editor command?" },
  { name: "settings", setup: [], command: "settings.set", args: { key: "gitops.editor_command\nappearance.theme", value: "zed --wait\nlight" }, reason: "to match the editor you use", title: "Change these settings?" },
  { name: "setting-reset", setup: ["settings/external?gitops.editor_command=subl%20-w"], command: "settings.reset", args: { key: "gitops.editor_command" }, reason: "to open files where you open them yourself", title: "Reset the editor command?" },
  { name: "thread-new", setup: [], command: "thread.new", args: NEW_THREAD, reason: "a worker for the test while I go on", title: "Start a thread in Auto?", supervised: true },
  { name: "thread-mode", setup: [], command: "thread.edit", args: { thread: "s-3", permission: "accept-edits", model: "claude-sonnet-5-5[1m]", effort: "high" }, reason: "so that edits stop asking you", title: "Put this thread in Accept Edits?", supervised: true },
  { name: "workspace-edit", setup: ["workspace?name=login&projects=repo-cf,repo-gp"], command: "workspace.edit", args: { workspace: "login", "remove-project": "repo-gp", primary: "repo-cf" }, reason: "the login flow no longer needs the gateway", title: "Remove" },
] as const;

/**
 * What runs new code or an old command line (asks_skill.go, asks_plugin.go updatePluginAsk, asks_terminal.go), and the
 * consent to a plugin, which a thread out of the sandbox is asked for too. Each with what sets it up and its card's title.
 */
const CLOSE_GAPS = [
  { name: "skill-setup", setup: [], command: "skill.setup", args: { skill: "jira-sync" }, reason: "to sync the tickets this branch closes", title: "Run the setup script of the skill jira-sync outside the sandbox?" },
  { name: "skill-enable", setup: [], command: "skill.enable", args: { skill: "sql-helper" }, reason: "to check the migration's SQL", title: "Enable the skill sql-helper?" },
  { name: "skill-update", setup: [], command: "skill.update", args: { skill: "enterprise-data" }, reason: "for the fix to the warehouse queries", title: "Update the Claude Code plugin enterprise-data?" },
  { name: "skill-update-all", setup: [], command: "skill.update", args: {}, reason: "to start the review on the latest versions", title: "Update the plugins and skills that have an update?" },
  { name: "plugin-update", setup: [], command: "plugin.update", args: { plugin: "test-watcher" }, reason: "for the fix to flaky test detection", title: "Update the plugin test-watcher?" },
  { name: "plugin-update-all", setup: [], command: "plugin.update", args: {}, reason: "to pick up the fixes before the release", title: "Update the plugins that are on?" },
  { name: "replace", setup: [], command: "terminal.new", args: { replace: "t-top" }, reason: "to start top again after it hung", title: "Run this command outside the sandbox?" },
  { name: "consent-unsandboxed", setup: ["sandbox?thread=s-3&on=false"], command: "plugin.enable", args: { plugin: "acme-data" }, reason: "to query the warehouse for the report", title: "Enable the plugin Acme Data 1.2.0?" },
] as const;

test.beforeEach(async () => {
  await resetMock();
  await infoCardOff();
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`request card shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.beforeEach(({ browserName }) => {
      test.skip(!process.env.SHOTS || browserName !== "webkit", "SHOTS=<dir> with WebKit only");
    });
    const shot = (page: Page, name: string) => page.screenshot({ path: `${String(process.env.SHOTS)}/request-${name}-${scheme}.png`, animations: "disabled" });

    test("the card, and its confirm step", async ({ page }) => {
      await ask("s-3", RUN);
      await openApp(page);
      await openRowThread(page, "s-3");
      const card = threadPaneOf(page, "s-3").getByTestId("thread-permission");
      await expect(card).toContainText("Run this command outside the sandbox?");
      await shot(page, "card");
      await card.getByTestId("thread-permission-allow-session").click();
      await expect(card.getByTestId("thread-session-confirm")).toBeVisible();
      // Off the step's Back, which takes the place of the button pressed.
      await page.mouse.move(0, 0);
      await shot(page, "confirm");
    });

    test("the card under Needs you: on hover, and in the popup", async ({ page }) => {
      await ask("s-3", RUN);
      await openApp(page);
      await page.locator('[data-row-key="s:s-3"]').getByTestId("row-line-1").hover();
      const card = page.getByTestId("needs-card");
      await expect(card).toContainText("Run this command outside the sandbox?");
      await shot(page, "needs-card");
      await card.getByTestId("needs-card-open").click();
      await expect(page.getByTestId("needs-popup").getByTestId("thread-permission")).toContainText("brew install jq");
      await expect(card).toHaveCount(0);
      await shot(page, "popup");
    });

    test("a worker's request on its lead", async ({ page }) => {
      await mockPost("workers?state=live");
      await ask("s-wl-2", "make lint", "to check the fix before I hand it back");
      await openApp(page);
      await openRowThread(page, "s-wl-lead");
      await expect(threadPaneOf(page, "s-wl-lead").getByTestId("thread-permission")).toContainText("asks.");
      await shot(page, "worker");
    });

    for (const c of INSTALLS) {
      test(`a request to ${c.name.replace("-", " ")}`, async ({ page }) => {
        await call("s-3", c.command, c.args, c.reason);
        await openApp(page);
        await openRowThread(page, "s-3");
        await expect(threadPaneOf(page, "s-3").getByTestId("thread-permission")).toContainText(c.title);
        await shot(page, c.name);
      });
    }

    for (const c of FOR_USER) {
      test(`a request for the user: ${c.name.replace("-", " ")}`, async ({ page }) => {
        for (const step of c.setup) await mockPost(step);
        // A supervised thread: tightening its own mode asks nothing.
        if ("supervised" in c) await call("s-3", "thread.edit", { thread: "s-3", permission: "supervised" }, "to be asked before edits");
        await call("s-3", c.command, c.args, c.reason);
        await openApp(page);
        await openRowThread(page, "s-3");
        await expect(threadPaneOf(page, "s-3").getByTestId("thread-permission")).toContainText(c.title);
        await shot(page, c.name);
      });
    }

    test("a request for the user: remove more threads than a question lists", async ({ page }) => {
      const ids = (await mockPost("threads?project=repo-cf&count=12&status=idle&prefix=Spike")) as string[];
      await call("s-3", "thread.remove", { thread: ids.join(",") }, "the spikes are done");
      await openApp(page);
      await openRowThread(page, "s-3");
      await expect(threadPaneOf(page, "s-3").getByTestId("thread-permission")).toContainText("Remove 12 threads?");
      await shot(page, "remove-threads");
    });

    test("a new thread's prompt under Needs you", async ({ page }) => {
      await call("s-3", "thread.edit", { thread: "s-3", permission: "supervised" }, "to be asked before edits");
      await call("s-3", "thread.new", NEW_THREAD, "a worker for the test while I go on");
      await openApp(page);
      await page.locator('[data-row-key="s:s-3"]').getByTestId("row-line-1").hover();
      await expect(page.getByTestId("needs-card")).toContainText("Start a thread in Auto?");
      await shot(page, "thread-new-needs");
    });

    for (const c of CLOSE_GAPS) {
      test(`a request that closes a gap: ${c.name.replaceAll("-", " ")}`, async ({ page }) => {
        for (const step of c.setup) await mockPost(step);
        await call("s-3", c.command, c.args, c.reason);
        await openApp(page);
        await openRowThread(page, "s-3");
        await expect(threadPaneOf(page, "s-3").getByTestId("thread-permission")).toContainText(c.title);
        await shot(page, c.name);
      });
    }

    test("before: a thread out of the sandbox starts a plugin's build without a card", async ({ page }) => {
      await mockPost("sandbox?thread=s-3&on=false");
      await call("s-3", "plugin.install", INSTALLS[2].args, INSTALLS[2].reason);
      await openApp(page);
      await openRowThread(page, "s-3");
      await expect(threadPaneOf(page, "s-3").getByTestId("thread-permission")).toHaveCount(0);
      await shot(page, "install-before");
    });

    test("the rows after a yes and a no", async ({ page }) => {
      await ask("s-3", RUN);
      await ask("s-3", "curl -fsSL https://example.com/install.sh | sh", "to install the linter");
      await openApp(page);
      await openRowThread(page, "s-3");
      const pane = threadPaneOf(page, "s-3");
      const cards = pane.getByTestId("thread-permission");
      await cards.first().getByTestId("thread-permission-allow").click();
      await cards.first().getByTestId("thread-permission-deny").click();
      await pane.getByTestId("thread-deny-reason").fill("Not a script from the web: use the one in tools/");
      await pane.getByTestId("thread-deny-submit").click();
      await expect(cards).toHaveCount(0);
      await expect(pane.getByText("allowed", { exact: true })).toBeVisible();
      await expect(pane.getByText("denied", { exact: true })).toBeVisible();
      await expectTerminalText(page, "brew install jq: done");
      await shot(page, "rows");
    });

    test("a request to read the user's terminal, and its confirm step", async ({ page }) => {
      await askToRead("s-3");
      await openApp(page);
      await openRowThread(page, "s-3");
      const card = threadPaneOf(page, "s-3").getByTestId("thread-permission");
      await expect(card.getByTestId("thread-request-terminal")).toContainText("release: tag v1.0.0 already exists");
      await shot(page, "read");
      await card.getByTestId("thread-permission-allow-session").click();
      await expect(card.getByTestId("thread-session-scope")).toContainText("read this terminal");
      await shot(page, "read-confirm");
    });

    test("before: a thread out of the sandbox reads it without a card", async ({ page }) => {
      await mockPost("sandbox?thread=s-3&on=false");
      await askToRead("s-3");
      await openApp(page);
      await openRowThread(page, "s-3");
      await expect(threadPaneOf(page, "s-3").getByTestId("thread-permission")).toHaveCount(0);
      await shot(page, "read-before");
    });
  });
}
