import { expect, test, type Locator, type Page } from "@playwright/test";
import { invocations, mockPost, mockUrl, openApp, openStreams, resetMock } from "./fixtures";
import { openFromMore } from "./emberMore";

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
  await expect(pane.getByTestId("ember-board-toggle")).toHaveAccessibleName("Board, 1 needs you");
  await page.mouse.move(0, 0);
  return pane;
}

/** Focus on a request from the Requests drawer (the request strip's quick look had it). */
async function focusOn(page: Page, pane: Locator, title: string) {
  await openFromMore(pane, "Requests");
  const drawer = page.getByRole("dialog", { name: "Requests" });
  await drawer.getByRole("region", { name: title }).getByRole("button", { name: "Focus" }).click();
  await expect(drawer).toBeHidden();
}

// Two tests rather than one: under a full suite's load the setup and six drawer round trips
// together came near the 20 s limit.
test("switching Focus between requests keeps each one's draft and the main chat's", async ({ page }) => {
  const pane = await setup(page);
  const editor = pane.getByTestId("thread-composer").locator('[contenteditable="true"]');
  await editor.fill("Tomorrow’s plan");
  await focusOn(page, pane, "Flaky test");
  await expect(editor).toBeFocused();
  await editor.fill("Please rerun the test");
  await focusOn(page, pane, "Notes API");
  await expect(editor).toHaveText("");
  await editor.fill("Let’s validate the request");
  await focusOn(page, pane, "Flaky test");
  await expect(editor).toHaveText("Please rerun the test");
  await pane.getByRole("button", { name: "Back to main chat" }).click();
  await expect(editor).toHaveText("Tomorrow’s plan");
});

test("Back to main chat, from the focus bar or the Requests drawer, keeps the request's draft", async ({ page }) => {
  const pane = await setup(page);
  const editor = pane.getByTestId("thread-composer").locator('[contenteditable="true"]');
  await editor.fill("Tomorrow’s plan");
  await focusOn(page, pane, "Notes API");
  await editor.fill("Let’s validate the request");
  await pane.getByRole("button", { name: "Back to main chat" }).click();
  await expect(editor).toHaveText("Tomorrow’s plan");
  await focusOn(page, pane, "Notes API");
  await expect(editor).toHaveText("Let’s validate the request");
  await openFromMore(pane, "Requests");
  await page.getByRole("dialog", { name: "Requests" }).getByRole("region", { name: "Notes API" }).getByRole("button", { name: "Back to main chat" }).click();
  await expect(editor).toHaveText("Tomorrow’s plan");
  // The question waits above the composer throughout.
  await expect(pane.getByTestId("ember-ask")).toBeVisible();
});

test("Answer on a Board card brings a live question up above the composer without leaving Focus", async ({ page }) => {
  const pane = await setup(page);
  const editor = pane.getByTestId("thread-composer").locator('[contenteditable="true"]');
  await focusOn(page, pane, "Flaky test");
  await editor.fill("A draft for the test");
  await mockPost("thread/ask?id=s-ember-team-put&kind=question");
  await pane.getByTestId("ember-board-toggle").click();
  const card = page.getByTestId("ember-board").locator('[data-testid="ember-task"][data-task="t-4c5d6e7f"]');
  await card.getByTestId("ember-task-answer").click();
  const question = pane.getByTestId("ember-ask").getByTestId("thread-question");
  await expect(question).toBeVisible();
  await expect(page.getByTestId("thread-question")).toHaveCount(1);
  await expect(page.getByTestId("needs-popup")).toHaveCount(0);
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
  await expect(pane.getByTestId("ember-focus-bar")).toBeVisible();
});

test("Reply on a Board card: shown on hover, its quote in Ember's composer, with the chat on screen or not", async ({ page }) => {
  const pane = await setup(page);
  const chips = pane.getByTestId("thread-composer").locator('[data-testid="prompt-tag"][data-tag-kind="cite"]');
  await pane.getByTestId("ember-board-toggle").click();
  const card = (id: string) => page.getByTestId("ember-board").locator(`[data-testid="ember-task"][data-task="${id}"]`);
  const reply = card("t-9c0d1e2f").getByTestId("ember-task-reply");
  await expect(reply).toHaveCSS("opacity", "0");
  await card("t-9c0d1e2f").hover();
  await expect(reply).toHaveCSS("opacity", "1");
  await reply.click();
  await expect(chips).toHaveAccessibleName(/^Quote: Bump wails to v3\.1 \(task t-9c0d1e2f\)/);
  await expect(pane.getByTestId("composer-input")).toBeFocused();
  // Ember's chat off screen, the Board kept: Reply opens the chat, and the quote goes in.
  await page.getByRole("switch", { name: /Closes with thread/ }).click();
  await page.getByTestId("thread-name").filter({ hasText: "Write thread docs" }).click();
  await expect(pane).toHaveCount(0);
  await card("t-3a4b5c6d").hover();
  await card("t-3a4b5c6d").getByTestId("ember-task-reply").click();
  await expect(chips).toHaveCount(2);
  await expect(chips.last()).toHaveAccessibleName(/^Quote: Fix the flaky TestSendSpawnFailure \(task t-3a4b5c6d\)/);
  await expect(pane.getByTestId("composer-input")).toBeFocused();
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
    test(`the header and the Board (${scheme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      const pane = await setup(page);
      const shot = (name: string, of: Page | Locator = pane) => of.screenshot({ path: shots + "/" + name + "-" + scheme + ".png", animations: "disabled", scale: "css" });
      // The flame has landed in the middle of the header.
      const centred = () => page.evaluate(() => {
        const box = (q: string) => document.querySelector(q)?.getBoundingClientRect();
        const [flame, head] = [box(".cf-ember-header .cf-flame"), box(".cf-ember-header")];
        return flame && head ? Math.round(flame.x + flame.width / 2 - (head.x + head.width / 2)) : null;
      });
      // Ember's flight is over (its trail is gone) and the sparks have taken their places: none moves
      // across a few frames but for its bob, and none is under the Board button (one that lost its
      // place there to a resize shrinks away where it stood).
      const settled = () => page.evaluate(async () => {
        const sparks = () => [...document.querySelectorAll(".cf-ember-header svg.spark")].map((s) => s.getBoundingClientRect());
        const frame = () => new Promise((done) => requestAnimationFrame(done));
        const before = sparks();
        for (let i = 0; i < 6; i++) await frame();
        const after = sparks();
        const board = document.querySelector("[data-testid=ember-board-toggle]")?.getBoundingClientRect().left ?? Infinity;
        const trail = document.querySelector("[data-testid=ember-air] > svg");
        return !trail?.childElementCount && before.length === after.length
          && after.every((b, i) => Math.abs(b.x - (before[i]?.x ?? Infinity)) <= 2 && b.right <= board);
      });
      const landed = async () => {
        await expect.poll(centred).toBe(0);
        await expect.poll(settled).toBe(true);
      };
      await landed();
      await shot("header");
      await pane.getByTestId("ember-more").click();
      await expect(page.getByRole("menuitem", { name: "Activity" })).toBeVisible();
      await shot("menu");
      await page.keyboard.press("Escape");
      await page.getByTestId("top-bar-sidebar-toggle").click();
      // Panes of 320px and 360px (the window's edges take 66px).
      for (const width of [320, 360]) {
        await page.setViewportSize({ width: width + 66, height: 700 });
        await landed();
        await page.mouse.move(0, 0);
        await shot("narrow-" + String(width));
      }
      await page.setViewportSize({ width: 1340, height: 940 });
      await page.getByTestId("top-bar-sidebar-toggle").click();
      // The daemon has the wide pane area (sent once the size holds still): the Board opens beside
      // the chat, not folded for want of room.
      const daemonWidth = async () => ((await (await fetch(`${mockUrl}/__mock/layout`)).json()) as { viewport: { width: number } }).viewport.width;
      await expect.poll(daemonWidth).toBeGreaterThan(900);
      await pane.getByTestId("ember-board-toggle").click();
      const card = page.getByTestId("ember-board").locator('[data-testid="ember-task"][data-task="t-1a2b3c4d"]');
      await card.hover();
      await shot("board", page);
      await card.getByTestId("ember-task-reply").click();
      await expect(pane.getByTestId("thread-composer").locator('[data-testid="prompt-tag"][data-tag-kind="cite"]')).toBeVisible();
      await page.mouse.move(0, 0);
      await shot("reply", page);
    });
  }
}
