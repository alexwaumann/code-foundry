import { expect, test } from "@playwright/test";
import { infoCardOff, invokeAs, mockPost, openApp, resetMock, row } from "./fixtures";

test("fileless visuals grow with content, inherit live theme and scroll with the conversation", async ({ page }) => {
  await resetMock();
  await infoCardOff();
  await mockPost("thread?state=idle");
  await page.emulateMedia({ colorScheme: "dark" });
  await openApp(page);
  await row(page, "s:s-r1").click();
  const html = '<svg viewBox="0 0 360 24"><rect width="200" height="20" fill="var(--cf-accent)"/></svg><details><summary>Rows</summary>' +
    Array.from({ length: 60 }, (_, i) => `<p>Entry ${String(i)}</p>`).join("") + "</details>";
  for (const fragment of ["<p>First result</p>", html]) {
    const r = await invokeAs("s-r1", "thread.visual.add", { html: fragment, title: "Results" });
    expect(r.ok, r.message).toBe(true);
  }
  const visuals = page.locator("[data-reply-visual]");
  await expect(visuals).toHaveCount(2);
  await expect(visuals.first()).toHaveText("First result");
  const chart = visuals.last();
  await expect(chart.locator("rect")).toBeVisible();
  const dark = await chart.evaluate(el => getComputedStyle(el).color);
  await page.emulateMedia({ colorScheme: "light" });
  await expect(chart).not.toHaveCSS("color", dark);
  await chart.getByText("Rows").click();
  const timeline = page.getByTestId("thread-timeline");
  const viewport = await timeline.evaluate(el => el.clientHeight);
  await expect.poll(() => chart.evaluate(el => el.clientHeight)).toBeGreaterThan(viewport);
  expect(await chart.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
  await expect(visuals.locator("iframe")).toHaveCount(0);
  const pane = await timeline.boundingBox();
  if (!pane) throw new Error("Missing timeline");
  await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2);
  await page.mouse.wheel(0, 1500);
  await expect.poll(() => timeline.evaluate(el => el.scrollTop)).toBeGreaterThan(500);
  await page.mouse.wheel(0, -500);
  await expect(timeline).not.toHaveAttribute("data-at-bottom", "true");
});
