import { expect, test, type Page } from "@playwright/test";
import { invocations, invokeAs, mockPost, openApp, resetMock, row } from "./fixtures";
import { paneWith, stripTabs, threadTabOpen } from "./shell-surfaces";

/**
 * The first-run welcome page: the real page from the pages skill, at the path the daemon places
 * it, opened as a tab linked to the welcome thread, beside it, as page.open does. Its four
 * steps render, a step-1 bubble sends its sentence to the thread, Add a project opens the
 * dialog and waits for what the user adds there (project.add from a page's click), the board
 * reads the thread's child's state, and the tab reloads when the file is rewritten (a page
 * outside every project).
 */

const PAGE = "/Users/dev/.code-foundry/artifacts/welcome.html";
const THREAD = "s-welcome";
const DEMO = "s-welcome-demo";
const inner = (page: Page) => page.frameLocator('[data-testid="file-html-frame"]');

/** Runs a command inside the welcome thread, as its CLI would. */
async function inThread(name: string, args: Record<string, string>): Promise<void> {
  expect((await invokeAs(THREAD, name, args)).ok).toBe(true);
}

test.beforeEach(async () => {
  await resetMock();
});

test("the welcome page beside its thread: steps, a sent bubble, Add a project, the board, a reload on write", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await mockPost("welcome");
  await openApp(page);
  await row(page, `s:${THREAD}`).click();
  await threadTabOpen(THREAD);
  await inThread("page.open", { path: PAGE, title: "Welcome" });
  await expect(stripTabs(paneWith(page, "file"))).toHaveText(["Welcome"]);

  const doc = inner(page);
  await expect(doc.getByRole("heading", { level: 2 })).toHaveText(["Say something to it", "Point it at your work", "Put several agents on it", "Make it yours"]);

  // A step-1 bubble sends its sentence to this thread.
  const sentence = "remember that I like short answers, and ask before you assume";
  await doc.getByRole("button", { name: new RegExp(sentence) }).click();
  await expect.poll(async () => (await invocations()).find((i) => i.name === "thread.send")?.args).toMatchObject({ text: sentence });
  await expect(doc.getByText("Sent:")).toBeVisible();

  // No project yet: Add a project opens the dialog, and the page's call waits for it. Closed, it
  // hears that nothing was added, which is no problem to show.
  const answered = async () => (await invocations()).filter((i) => i.name === "project.added").map((i) => i.args.answer);
  await doc.getByRole("button", { name: "Add a project…" }).click();
  await expect(page.getByTestId("add-project-dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("add-project-dialog")).toHaveCount(0);
  await expect.poll(answered).toEqual(["cancelled"]);
  await expect(doc.getByRole("alert")).toHaveCount(0);
  // A folder added there: the page hears of the project, and its watch shows it.
  await doc.getByRole("button", { name: "Add a project…" }).click();
  await page.getByTestId("add-project-local-input").fill("src/code-foundry");
  await page.getByTestId("add-project-local-submit").click();
  await expect(page.getByTestId("add-project-dialog")).toHaveCount(0);
  await expect.poll(answered).toEqual(["cancelled", "project"]);
  await expect(doc.getByText("code-foundry", { exact: true })).toBeVisible();

  // The board lists the thread's child and reads its state; finished is done, not a request.
  const demo = doc.getByRole("button", { name: /What this project is/ });
  await expect(demo).toContainText("Working");
  await mockPost(`thread/status?id=${DEMO}&status=attention&reason=finished`);
  await expect(demo).toContainText("Finished");
  await mockPost(`thread/status?id=${DEMO}&status=attention&reason=${encodeURIComponent("permission: Bash")}`);
  await expect(demo).toContainText("Needs permission");

  // Outside every project, the tab still follows a write of the file.
  await mockPost(`fs/write?path=${encodeURIComponent(PAGE)}&text=${encodeURIComponent('<!doctype html><h1 id="new">Rewritten</h1>')}`);
  await expect(doc.locator("#new")).toHaveText("Rewritten");
});
