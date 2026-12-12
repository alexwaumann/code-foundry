import { expect, test } from "@playwright/test";
import { mockPost, openApp, resetMock } from "./fixtures";

test("a later reference scrolls to the original result; its disclosure opens in place on a narrow pane", async ({ page }) => {
  await resetMock();
  await mockPost("ember?enabled=true");
  await page.setViewportSize({ width: 740, height: 810 });
  await openApp(page);
  await page.getByTestId("sidebar-ember").click();
  const chat = page.getByTestId("ember-pane");
  const link = chat.getByRole("button", { name: "Go to result for Add release notes for 0.20" }).last();
  const card = chat.getByRole("region", { name: "Add release notes for 0.20" });
  await expect(link).toBeInViewport();
  await expect(card).not.toBeInViewport();
  await link.press("Enter");
  await expect(card).toBeInViewport({ ratio: 1 });
  const toggle = card.getByRole("button", { name: "1 thread" });
  const top = await toggle.evaluate((el) => el.getBoundingClientRect().top);
  await toggle.press("Space");
  const worker = card.getByRole("button", { name: /Open thread/ });
  await expect(worker).toBeInViewport({ ratio: 1 });
  await expect(toggle).toBeFocused();
  expect(await toggle.evaluate((el) => el.getBoundingClientRect().top)).toBeCloseTo(top, 0);
  expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  // A real board update lengthens the same result. The summary can expand and shrink
  // without closing the thread list or losing its place.
  const args = { id: "t-1a2b3c4d", outcome: Array.from({ length: 10 }, (_, i) => `Release note ${String(i + 1)}`).join("\n") };
  await page.evaluate(`__cfModule("/src/stores/commands.ts").then(m => m.runCommandForResult("ember.task.done", ${JSON.stringify(args)}, {quiet:true}))`);
  const more = card.getByRole("button", { name: "Show more" });
  await expect(more).toBeVisible();
  const folded = await card.evaluate((el) => el.clientHeight);
  await more.click();
  await expect.poll(() => card.evaluate((el) => el.clientHeight)).toBeGreaterThan(folded);
  await card.getByRole("button", { name: "Show less" }).click();
  await expect.poll(() => card.evaluate((el) => el.clientHeight)).toBe(folded);
  await worker.click();
  await expect(page.getByTestId("thread-pane").locator('[data-testid="thread-timeline"]')).toBeVisible();
});
