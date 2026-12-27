import { expect, test, type Locator, type Page } from "@playwright/test";
import { mockPost, openApp, resetMock } from "./fixtures";

// Which messages group, where the time shows and who spoke: unit-tested in src/ember/lib/emberBubbles.test.ts and
// src/ember/components/EmberTimeline.test.tsx. Here: where the bubbles sit, their colours from the theme, and
// that nothing spills at a narrow or wide pane.

async function open(page: Page, width: number, scheme: "dark" | "light") {
  await resetMock();
  await mockPost("ember?enabled=true");
  await page.emulateMedia({ colorScheme: scheme });
  await page.setViewportSize({ width, height: 900 });
  await openApp(page);
  await page.getByTestId("sidebar-ember").click();
  // A narrow window: the sidebar folds to its rail, leaving the pane about 360px.
  if (width < 1000) await page.getByTestId("top-bar-sidebar-toggle").click();
  const chat = page.getByTestId("ember-pane");
  await expect(chat.locator('.cf-ember-entry[data-speaker="ember"]').last()).toBeVisible();
  return chat;
}

for (const [width, scheme] of [[1440, "dark"], [420, "light"]] as const) {
  test(`the user's bubbles sit at the right in the accent's tint, Ember's at the left on a neutral surface (${String(width)}px, ${scheme})`, async ({ page }) => {
    const chat = await open(page, width, scheme);
    const timeline = chat.getByTestId("thread-timeline");
    const you = chat.locator('.cf-ember-entry[data-speaker="you"] .bubble').last();
    const ember = chat.locator('.cf-ember-entry[data-speaker="ember"] .a-md').last();
    await you.scrollIntoViewIfNeeded();
    // Each hugs its own side of the message column: the user's its right edge, Ember's its left.
    const side = (l: Locator) => l.evaluate((el) => {
      const entry = el.closest(".cf-ember-entry");
      if (!entry) return null;
      const e = entry.getBoundingClientRect();
      const b = el.getBoundingClientRect();
      const pad = parseFloat(getComputedStyle(entry).paddingLeft);
      return { left: b.left - (e.left + pad), right: e.right - b.right, width: b.width, column: e.width - pad };
    });
    const [y, e] = [await side(you), await side(ember)];
    expect(Math.abs(y?.right ?? 99)).toBeLessThan(1);
    expect(Math.abs(e?.left ?? 99)).toBeLessThan(1);
    // Neither is a full-width block of prose.
    for (const b of [y, e]) expect(b?.width ?? 0).toBeLessThan((b?.column ?? 0) * 0.83);
    const colours = await page.evaluate(([a, b]) => [a, b].map((el) => el ? getComputedStyle(el).backgroundColor : ""), [await you.elementHandle(), await ember.elementHandle()]);
    expect(colours[0]).not.toBe(colours[1]);
    for (const c of colours) expect(c).not.toMatch(/^(rgba\(0, 0, 0, 0\)|transparent)?$/);
    // Nothing in the conversation is wider than its column.
    expect(await timeline.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  });
}
