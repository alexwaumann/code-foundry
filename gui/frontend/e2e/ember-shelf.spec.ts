import { expect, test, type Page } from "@playwright/test";
import { invocations, mockPost, openApp, openStreams, resetMock } from "./fixtures";

async function setup(page: Page) {
  await resetMock();
  await mockPost("ember?enabled=true&versions=2");
  await mockPost("thread/status?id=s-ember-team-put&status=attention&reason=" + encodeURIComponent("question: Return 404 or 422 for a bad id?"));
  await page.setViewportSize({ width: 1340, height: 940 });
  await openApp(page);
  await page.getByTestId("sidebar-ember").click();
  const pane = page.getByTestId("ember-pane");
  await expect(pane.getByTestId("ember-ask")).toBeVisible();
  const run = async (verb: string, args: Record<string, string>) => {
    const response = await page.evaluate<{ resultJson: string }>(`__cfModule("/src/stores/commands.ts").then(m => m.runCommandForResult("ember.${verb}", ${JSON.stringify(args)}, {quiet:true}))`);
    return JSON.parse(response.resultJson) as unknown;
  };
  for (const [query, title, task] of [
    ["TestSendSpawnFailure", "Flaky test", "t-3a4b5c6d"],
    ["ship this week", "Release plan", ""],
    ["Leave the notes API", "Notes API", "t-4c5d6e7f"],
  ] as const) {
    const { items } = await run("request.messages", { query }) as { items: { itemId: string }[] };
    const id = items[0]?.itemId;
    if (!id) throw new Error("Missing message for " + title);
    await run("request.add", { id, title });
    if (task) await run("request.link", { id, task });
    else await run("task.add", { title: "Check candidate PRs", state: "doing", request: id });
  }
  await expect(pane.getByTestId("ember-shelf").getByRole("button", { name: "Notes API, Needs you" })).toBeVisible();
  await page.mouse.move(0, 0);
  return pane;
}

test("looking in on a worker and switching Focus protect each of three drafts", async ({ page }) => {
  const pane = await setup(page);
  const shelf = pane.getByTestId("ember-shelf");
  const editor = pane.getByTestId("thread-composer").locator('[contenteditable="true"]');
  await editor.fill("Tomorrow’s plan");
  const testFix = shelf.getByRole("button", { name: /^Flaky test,/ });
  const notes = shelf.getByRole("button", { name: /^Notes API,/ });
  await testFix.click();
  await page.getByRole("button", { name: "Focus on request" }).click();
  await expect(editor).toBeFocused();
  await editor.fill("Please rerun the test");
  await notes.click();
  const question = page.getByRole("dialog", { name: "Notes API" });
  await expect(question.getByText(/Return 404/)).toBeVisible();
  await expect(editor).toHaveText("Please rerun the test");
  await page.keyboard.press("Escape");
  await expect(question).toBeHidden();
  await expect(editor).toBeFocused();
  await notes.click();
  await question.getByRole("button", { name: "Switch focus" }).click();
  await expect(editor).toHaveText("");
  await editor.fill("Let’s validate the request");
  await testFix.click();
  await page.getByRole("button", { name: "Switch focus" }).click();
  await expect(editor).toHaveText("Please rerun the test");
  await pane.getByRole("button", { name: "Back to main chat" }).click();
  await expect(editor).toHaveText("Tomorrow’s plan");
  // The question waits above the composer whether the strip is open or not, and only there.
  await shelf.getByRole("button", { name: "Collapse requests" }).click();
  await expect(pane.getByTestId("ember-ask")).toBeVisible();
  await shelf.getByRole("button", { name: "Expand requests" }).click();
  await expect(pane.getByTestId("ember-ask")).toBeVisible();
});

test("answer a live question above the composer without leaving Focus", async ({ page }) => {
  const pane = await setup(page);
  const shelf = pane.getByTestId("ember-shelf");
  const editor = pane.getByTestId("thread-composer").locator('[contenteditable="true"]');
  await shelf.getByRole("button", { name: /^Flaky test,/ }).click();
  await page.getByRole("button", { name: "Focus on request" }).click();
  await editor.fill("A draft for the test");
  await mockPost("thread/ask?id=s-ember-team-put&kind=question");
  await shelf.getByRole("button", { name: /^Notes API,/ }).click();
  await page.getByRole("dialog", { name: "Notes API" }).getByRole("button", { name: "Answer above the message box" }).click();
  const question = pane.getByTestId("ember-ask").getByTestId("thread-question");
  await expect(question).toBeVisible();
  await expect(page.getByTestId("thread-question")).toHaveCount(1);
  await question.focus();
  await page.keyboard.press("2");
  await expect(question.getByRole("radio").nth(1)).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Enter");
  await expect(question).toBeHidden();
  await expect(editor).toBeFocused();
  const answers = (await invocations()).filter((i) => i.name === "thread.respond");
  expect(answers).toHaveLength(1);
  expect(answers[0]?.args.answer).toContain("Blue");
  await expect(editor).toHaveText("A draft for the test");
  await expect(shelf.getByRole("button", { name: /Flaky test, .*in focus/ })).toBeVisible();
  await page.evaluate(`__cfModule("/src/stores/commands.ts").then(m => m.runCommandForResult("ember.task.done", { id:"t-4c5d6e7f", outcome:"API validated." }, {quiet:true}))`);
  await expect(shelf.getByRole("button", { name: "Notes API, Ready to review" })).toBeVisible();
  await pane.getByRole("button", { name: "Back to main chat" }).click();
  await pane.getByRole("button", { name: "Notes API finished" }).click();
  await expect(page.getByRole("dialog", { name: "Notes API" })).toContainText("API validated.");
  await page.keyboard.press("Escape");
  await pane.getByRole("button", { name: "Dismiss finished requests" }).click();
  await expect(pane.getByText("While you were focused")).toHaveCount(0);
});

test("the questions above the composer hold one worker's stream at a time, and none while folded", async ({ page }) => {
  await resetMock();
  await mockPost("ember?enabled=true");
  await openApp(page);
  await page.getByTestId("sidebar-ember").click();
  const pane = page.getByTestId("ember-pane");
  await expect(pane.getByTestId("thread-text").first()).toBeVisible();
  await expect.poll(async () => (await openStreams())["ThreadService/WatchThread"]).toBe(1);
  for (const id of ["s-ember-notes", "s-ember-team-put"]) {
    await mockPost(`thread/status?id=${id}&status=attention&reason=` + encodeURIComponent("question: Which one?"));
  }
  const ask = pane.getByTestId("ember-ask");
  await expect(ask).toContainText("1 of 2");
  await expect.poll(async () => (await openStreams())["ThreadService/WatchThread"]).toBe(2);
  await ask.getByRole("button", { name: "Next question" }).click();
  await expect(ask).toContainText("2 of 2");
  await expect.poll(async () => (await openStreams())["ThreadService/WatchThread"]).toBe(2);
  await ask.getByRole("button", { name: "Fold the questions" }).click();
  await expect(ask).toHaveText("2 questions waiting");
  await expect.poll(async () => (await openStreams())["ThreadService/WatchThread"]).toBe(1);
});

const shots = process.env.SHOTS;
if (shots) {
  for (const scheme of ["dark", "light"] as const) {
    test(`a first conversation (${scheme})`, async ({ page }) => {
      await resetMock();
      await mockPost("ember?enabled=true&empty=true");
      await page.emulateMedia({ colorScheme: scheme });
      await openApp(page);
      await page.getByTestId("sidebar-ember").click();
      const pane = page.getByTestId("ember-pane");
      await expect(pane.getByTestId("ember-empty")).toBeVisible();
      await pane.screenshot({ path: shots + "/welcome-" + scheme + ".png", animations: "disabled", scale: "css" });
    });
    test(`four requests (${scheme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      const pane = await setup(page);
      await pane.screenshot({ path: shots + "/after-" + scheme + ".png", animations: "disabled", scale: "css" });
      const shelf = pane.getByTestId("ember-shelf");
      await shelf.getByRole("button", { name: /^Release notes/ }).click();
      await page.getByRole("radio", { name: /Add release notes/ }).click();
      await page.getByRole("button", { name: "Focus on request" }).click();
      await expect(pane.getByRole("img", { name: /v2: docs/ })).toBeInViewport();
      await expect(pane.getByTestId("ember-focus-bar")).toBeVisible();
      await pane.screenshot({ path: shots + "/focus-" + scheme + ".png", animations: "disabled", scale: "css" });
      await mockPost("thread/ask?id=s-ember-team-put&kind=question");
      await expect(pane.getByTestId("ember-ask").getByTestId("thread-question")).toBeVisible();
      await page.screenshot({ path: shots + "/quick-" + scheme + ".png", animations: "disabled", scale: "css" });
      await page.getByTestId("top-bar-sidebar-toggle").click();
      await page.setViewportSize({ width: 420, height: 775 });
      await expect(pane.getByTestId("ember-focus-bar")).toBeInViewport();
      await pane.screenshot({ path: shots + "/narrow-" + scheme + ".png", animations: "disabled", scale: "css" });
    });
  }
}
