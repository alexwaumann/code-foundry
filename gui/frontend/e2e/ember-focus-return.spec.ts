import { expect, test, type Page } from "@playwright/test";
import { mockPost, openApp, resetMock } from "./fixtures";
import { untilStill } from "./timelineStill";

async function start(page: Page) {
  await resetMock();
  await mockPost("ember?enabled=true&versions=2");
  await page.setViewportSize({ width: 1400, height: 920 });
  await openApp(page);
  await page.getByTestId("sidebar-ember").click();
  const chat = page.getByTestId("ember-pane");
  await chat.getByRole("region", { name: "Add release notes for 0.20" }).scrollIntoViewIfNeeded();
  await chat.getByRole("region", { name: "Add release notes for 0.20" }).getByRole("button", { name: "Open preview" }).click();
  await expect(chat.getByRole("img", { name: /v2: docs/ })).toBeInViewport();
  const editor = chat.getByTestId("thread-composer").locator('[contenteditable="true"]');
  await editor.fill("One more thing for tomorrow…");
  const focus = chat.getByRole("button", { name: /^Focus on Release notes/ });
  const back = chat.getByRole("button", { name: "Back to main chat" });
  return { chat, editor, focus, back };
}

async function discuss(page: Page) {
  const app = await start(page);
  const { chat, editor, focus, back } = app;
  await focus.click();
  await expect(editor).toBeFocused();
  await editor.fill("Keep the upgrade separate from this release.");
  await editor.press("Enter");
  await expect(chat.getByTestId("thread-user").filter({ hasText: "Keep the upgrade" })).toBeInViewport();
  await mockPost("thread/stream?id=s-resident-ember&text=I%20kept%20the%20upgrade%20separate.");
  await mockPost("thread/finish?id=s-resident-ember&rest=");
  await expect(chat.getByText(/I kept the upgrade separate/).first()).toBeVisible();
  await back.click();
  await expect(editor).toBeFocused();
  return app;
}

const shots = process.env.SHOTS;
if (shots) {
  for (const scheme of ["dark", "light"] as const) {
    test(`return to Main chat (${scheme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      const { chat } = await discuss(page);
      const shot = async (name: string) => {
        await page.mouse.move(0, 0);
        await chat.screenshot({ path: shots + "/focus-" + name + "-" + scheme + ".png", animations: "disabled", scale: "css" });
      };
      await shot("return");
      const review = chat.getByRole("button", { name: /Review summary/ });
      await review.click();
      await expect(page.getByRole("textbox", { name: "Edit summary" })).toBeFocused();
      await shot("edit");
      await page.keyboard.press("Escape");
      await page.getByTestId("top-bar-sidebar-toggle").click();
      await page.setViewportSize({ width: 420, height: 760 });
      await shot("narrow");
      await review.click();
      await expect(page.getByRole("button", { name: "Share in main chat" })).toBeInViewport({ ratio: 1 });
      await shot("edit-narrow");
      await page.keyboard.press("Escape");
      await chat.getByRole("button", { name: /^Focus on Release notes/ }).click();
      await expect(chat.getByRole("button", { name: "Back to main chat" })).toBeInViewport({ ratio: 1 });
      await shot("narrow-resumed");
    });
  }
}

test("returning from the summary editor leaves the prompt ready and posts one ordinary message", async ({ page }) => {
  const { chat, editor } = await discuss(page);
  const review = chat.getByRole("button", { name: /Review summary/ });
  await review.click();
  const summary = page.getByRole("textbox", { name: "Edit summary" });
  await expect(summary).toBeFocused();
  const note = "We left the upgrade for a separate release.";
  await summary.fill(note);
  await summary.press("Escape");
  await expect(editor).toHaveText("One more thing for tomorrow…");
  await review.click();
  await expect(summary).toHaveValue(note);
  await page.getByRole("button", { name: "Share in main chat" }).click();
  await expect(chat.getByTestId("thread-user").filter({ hasText: note })).toBeInViewport();
  await expect(editor).toHaveText("One more thing for tomorrow…");
});

test("Focus and Main chat restore their own row, selections and attachment chips", async ({ page }) => {
  const { chat, editor, focus, back } = await start(page);
  const timeline = chat.getByTestId("thread-timeline");
  const selected = () => page.evaluate(() => window.getSelection()?.toString());
  const top = () => timeline.evaluate((el) => el.scrollTop);
  // The row at the list's top and where it sits: a row above it measured since (shorter or taller
  // than its estimate) moves scrollTop, not what the reader sees.
  const place = () => timeline.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const row = [...el.querySelectorAll("[data-index]")].find((r) => r.getBoundingClientRect().bottom > box.top);
    return row ? `${row.getAttribute("data-index") ?? ""}@${String(Math.round(row.getBoundingClientRect().top - box.top))}` : "";
  });
  const file = chat.getByTestId("thread-file-input");
  const image = await chat.getByRole("img", { name: /v2: docs/ }).screenshot();
  const attach = (name: string) => file.setInputFiles([{ name, mimeType: "image/png", buffer: image }]);
  // Off the bottom (the result arrived there), so Main chat has a row of its own to return to.
  await untilStill(timeline);
  await timeline.hover();
  await page.mouse.wheel(0, -400);
  await expect.poll(() => timeline.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeGreaterThan(200);

  await editor.press("Meta+ArrowRight");
  await attach("main.png");
  await expect(chat.getByTestId("prompt-chip")).toBeVisible();
  await editor.press("Meta+ArrowLeft");
  await editor.press("Shift+ArrowRight");
  await expect.poll(selected).toBe("O");
  const main = await place();
  await focus.click();
  await expect(editor).toBeFocused();
  await expect(chat.getByTestId("thread-user").filter({ hasText: "Write the release notes" })).toBeInViewport({ ratio: 1 });
  await expect(chat.getByTestId("attachment")).toHaveCount(0);
  await editor.fill("Adjust the headings");
  await attach("draft.png");
  await expect(chat.getByTestId("prompt-chip")).toBeVisible();
  await untilStill(timeline);
  await timeline.hover();
  await page.mouse.wheel(0, -3000);
  await expect.poll(top).toBe(0);
  // After staging the chip and scrolling, WebKit can leave the caret
  // after the chip. Establish the start of the draft before selecting.
  await editor.press("Meta+a");
  await expect.poll(selected).toContain("Adjust the headings");
  // A key pressed within milliseconds of the selection can be lost. At the start another one changes nothing.
  await expect(async () => {
    await editor.press("ArrowLeft");
    expect(await selected()).toBe("");
  }).toPass();
  await editor.press("ArrowRight");
  await editor.press("ArrowRight");
  await editor.press("Shift+ArrowLeft");
  await expect.poll(selected).toBe("d");
  await editor.press("Escape");
  await expect(editor).toBeFocused();
  await expect.poll(selected).toBe("O");
  await expect.poll(place).toBe(main);
  await expect(chat.getByTestId("attachment-open")).toHaveAccessibleName(/main.png/);
  await focus.click();
  await expect(editor).toBeFocused();
  await expect.poll(top).toBe(0);
  await expect.poll(selected).toBe("d");
  await expect(chat.getByTestId("attachment-open")).toHaveAccessibleName(/draft.png/);
  await page.keyboard.press("Shift+ArrowLeft");
  await expect.poll(selected).toBe("Ad");
  await back.click();
  await expect.poll(place).toBe(main);
  await expect.poll(selected).toBe("O");
});

test("a direct switch keeps two request carets and returns to Main chat’s saved file and version", async ({ page }) => {
  const { chat, editor, focus } = await start(page);
  await page.evaluate(`(async () => {
    const items = (await __cfModule("/src/stores/thread.ts")).getThreadItems("s-resident-ember");
    const id = items.find((it) => it.kind === "user" && it.text.startsWith("TestSendSpawnFailure")).id;
    const { runCommandForResult } = await __cfModule("/src/stores/commands.ts");
    await runCommandForResult("ember.request.add", { id, title: "Flaky test" }, {quiet:true});
    await runCommandForResult("ember.request.link", { id, task: "t-3a4b5c6d" }, {quiet:true});
  })()`);
  const panel = chat.getByRole("complementary", { name: "Preview" });
  await panel.getByRole("button", { name: "v1 · Original" }).click();
  const file = panel.getByRole("combobox", { name: "Saved file" });
  await file.click();
  await page.getByRole("option", { name: /0\.20\.md/ }).click();
  await focus.click();
  await expect(editor).toBeFocused();
  await page.keyboard.type("Keep the draft on v1");
  await editor.press("ArrowLeft");
  await editor.press("ArrowLeft");
  await expect.poll(() => page.evaluate(() => getSelection()?.anchorOffset)).toBe("Keep the draft on ".length);
  async function switchTo(task: string, title: RegExp) {
    // A card sits under the reply that delivered it: the task's live line goes there.
    await chat.getByTestId("ember-live-line").filter({ hasText: task }).click();
    await chat.getByRole("region", { name: task }).getByRole("button", { name: "Open preview" }).click();
    if (shots && task.startsWith("Fix the flaky")) {
      await chat.getByRole("button", { name: title }).waitFor();
      await page.mouse.move(0, 0);
      await chat.screenshot({ path: shots + "/focus-switch.png", animations: "disabled", scale: "css" });
    }
    await chat.getByRole("button", { name: title }).click();
    await expect(editor).toBeFocused();
  }
  const other = () => switchTo("Fix the flaky TestSendSpawnFailure", /^Switch focus to Flaky test/);
  await other();
  await expect(chat.getByTestId("thread-user").filter({ hasText: "TestSendSpawnFailure fails" })).toBeInViewport({ ratio: 1 });
  await page.keyboard.type("Run the tests?");
  await editor.press("ArrowLeft");
  await switchTo("Add release notes for 0.20", /^Switch focus to Release notes/);
  await page.keyboard.type("the original ");
  await expect(editor).toHaveText("Keep the draft on the original v1");
  await other();
  await page.keyboard.type(" again");
  await expect(editor).toHaveText("Run the tests again?");
  await editor.press("Escape");
  await expect(editor).toHaveText("One more thing for tomorrow…");
  await expect(panel.getByRole("button", { name: "v1 · Original" })).toHaveAttribute("aria-pressed", "true");
  await expect(file).toContainText("0.20.md");
});
