import { expect, test } from "@playwright/test";
import { mockPost, openApp, resetMock } from "./fixtures";

test("Ember links to the waiting worker and marks what is new with one line when work finishes in another tab", async ({ page }) => {
  await resetMock();
  await mockPost("ember?enabled=true");
  await openApp(page);
  const row = page.getByTestId("sidebar-ember");
  const pane = page.getByTestId("ember-pane");
  const line = pane.getByTestId("ember-since");
  await row.click();
  await expect(pane.getByTestId("thread-text").first()).toBeVisible();
  await mockPost("thread/status?id=s-ember-team-put&status=attention&reason=" + encodeURIComponent("question: 404 or 422?"));
  await pane.getByTestId("ember-ask").getByRole("button", { name: "Open thread Notes API: validate PUT /notes/:id" }).click();
  await expect(page.locator('[data-thread-id="s-ember-team-put"][data-region="content"]')).toBeVisible();

  const task = (verb: string, args: Record<string, string>) =>
    page.evaluate<{ resultJson: string }>(`__cfModule("/src/stores/commands.ts").then(m => m.runCommandForResult("ember.task.${verb}", ${JSON.stringify(args)}, {quiet:true}))`);
  const result = await task("add", { title: "Review release notes", state: "doing" });
  const { id } = JSON.parse(result.resultJson) as { id: string };
  await task("done", { id, outcome: "Ready for review" });
  await row.click();
  await expect(line).toContainText("1 finished");
  // Settings saves through the daemon; the line keeps its place for the rest of the visit.
  await line.getByRole("button", { name: "Adjust Ember’s updates" }).click();
  const choice = page.getByRole("combobox", { name: "Interruptions" });
  await choice.click();
  await page.getByRole("option", { name: /Decisions only/ }).click();
  await expect(choice).toHaveAttribute("data-value", "decisions");
  await page.getByRole("button", { name: "Close settings" }).click();
  await expect(pane.getByTestId("ember-ask")).toBeVisible();
  await expect(line).toContainText("1 finished");
  // Writing to Ember ends it.
  await pane.getByTestId("thread-composer").getByTestId("composer-input").click();
  await page.keyboard.type("Thanks");
  await page.keyboard.press("Enter");
  await expect(line).toHaveCount(0);
});

test("back to a long stretch of news, the chat opens at the New since line; to a short one, at the bottom", async ({ page }) => {
  await resetMock();
  await mockPost("ember?enabled=true");
  await openApp(page);
  const row = page.getByTestId("sidebar-ember");
  const pane = page.getByTestId("ember-pane");
  const list = pane.getByTestId("thread-timeline");
  const line = pane.getByTestId("ember-since");
  const task = (verb: string, args: Record<string, string>) =>
    page.evaluate<{ resultJson: string }>(`__cfModule("/src/stores/commands.ts").then(m => m.runCommandForResult("ember.task.${verb}", ${JSON.stringify(args)}, {quiet:true}))`);
  const away = async (replies: number) => {
    await page.getByTestId("thread-name").filter({ hasText: "Write thread docs" }).click();
    await expect(pane).toHaveCount(0);
    const { id } = JSON.parse((await task("add", { title: "Review release notes", state: "doing" })).resultJson) as { id: string };
    await task("done", { id, outcome: "Ready for review" });
    const say = "Review release notes is done. " + "The notes are grouped by feature, each with a link to its pull request. ".repeat(6);
    for (let i = 0; i < replies; i++) await mockPost(`ember/deliver?task=${id}&text=${encodeURIComponent(say)}`);
    await row.click();
  };
  await row.click();
  await expect(pane.getByTestId("thread-text").first()).toBeVisible();

  // Four long replies: taller than the view, so the first of them is where reading starts.
  await away(4);
  await expect(line).toBeVisible();
  await expect.poll(async () => {
    const [box, at] = await Promise.all([list.boundingBox(), line.boundingBox()]);
    return box && at ? Math.round(at.y - box.y) : null;
  }).toBe(8);
  await expect(list).not.toHaveAttribute("data-at-bottom");

  // Only the board changed: the line closes the chat, which opens at its bottom.
  await away(0);
  await expect(line).toBeVisible();
  await expect(list).toHaveAttribute("data-at-bottom", "true");
  const [box, at] = await Promise.all([list.boundingBox(), line.boundingBox()]);
  expect(at && box && at.y + at.height <= box.y + box.height).toBe(true);
});

test("a delivered prompt opens the private editor and the saved source survives closing and reopening the drawer", async ({ page }) => {
  await resetMock();
  await mockPost("ember?enabled=true&empty=true");
  await openApp(page);
  const pane = page.getByTestId("ember-pane");
  const memory = page.getByRole("dialog", { name: "What Ember remembers" });
  const message = "Keep the release notes short for this project.";
  const fact = "Publish concise release notes.";
  await page.getByTestId("sidebar-ember").click();
  await pane.getByTestId("thread-composer").getByTestId("composer-input").click();
  await page.keyboard.type(message);
  await page.keyboard.press("Enter");
  const sent = pane.getByTestId("thread-user").filter({ hasText: message });
  await sent.locator(".bubble").hover();
  await sent.getByTestId("ember-remember-prompt").click();
  const editor = memory.getByLabel("What should Ember remember?");
  await expect(editor).toHaveValue(message);
  await editor.fill(fact);
  await memory.getByRole("button", { name: "Project", exact: true }).click();
  await memory.getByLabel("Project", { exact: true }).fill("Code Foundry");
  await memory.getByRole("button", { name: "Remember", exact: true }).click();
  await expect(memory.getByText(fact)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(memory).toHaveCount(0);
  await pane.getByTestId("ember-memory").click();
  const saved = memory.getByTestId("ember-memory-entry").filter({ hasText: fact });
  await saved.getByRole("button", { name: "Source" }).click();
  await expect(saved.locator("blockquote")).toContainText(message);
  await memory.getByRole("button", { name: "Close memory" }).click();
  await expect(pane.getByTestId("ember-memory")).toBeFocused();
});
