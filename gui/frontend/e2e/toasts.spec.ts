import { expect, test, type Page } from "@playwright/test";
import { openApp, resetMock } from "./fixtures";

/**
 * The toast card's colours per level, in both schemes (docs/notes/toast-levels.md): what only
 * the real theme CSS shows. What notify passes to sonner and what the card holds:
 * src/lib/notify.test.tsx.
 */

test.beforeEach(async () => {
  await resetMock();
});

const LEVELS = ["success", "info", "warning", "error"] as const;

/** Shows a toast through the app's notify (src/lib/notify.ts), by the dev build's module hook. */
async function show(page: Page, calls: string): Promise<void> {
  await page.evaluate(`__cfModule("/src/lib/notify.ts").then((m) => { ${calls}; })`);
}

/** A slot's colour as the browser computes it (rgb()), to compare with a computed style. */
const slot = (page: Page, name: string) =>
  page.evaluate((n) => {
    const probe = document.createElement("span");
    probe.style.color = `var(${n})`;
    document.body.append(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    return c;
  }, name);

const card = (page: Page, title: string) => page.locator("[data-sonner-toast]").filter({ has: page.locator("[data-title]", { hasText: title }) });

for (const scheme of ["dark", "light"] as const) {
  test(`${scheme}: a level tints its card and colours its icon and title; buttons stay neutral; progress is plain`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await openApp(page);
    for (const level of LEVELS) {
      await show(page, `m.notify({ level: "${level}", id: "${level}", title: "A ${level}", description: "Why", action: { label: "Open", onClick: () => {} }, duration: 60000 })`);
      const t = card(page, `A ${level}`);
      await expect(t).toBeVisible();
      await expect(t.locator("[data-title]")).toHaveCSS("color", await slot(page, `--cf-${level}-text`));
      await expect(t.locator("[data-icon]")).toHaveCSS("color", await slot(page, `--cf-${level}`));
      await expect(t.locator("[data-description]")).toHaveCSS("color", await slot(page, "--cf-text-secondary"));
      await expect(t.locator("button[data-action]")).toHaveCSS("background-color", await slot(page, "--cf-text"));
      expect(await t.evaluate((el) => getComputedStyle(el).borderTopColor)).not.toBe(await slot(page, "--cf-border"));
      await show(page, `m.dismissNotice("${level}")`);
    }
    await show(page, `m.notifyProgress({ id: "p", title: "Preparing worktree for #63…" })`);
    const p = card(page, "Preparing worktree for #63…");
    await expect(p).toHaveCSS("border-top-color", await slot(page, "--cf-border"));
    await expect(p.locator("[data-title]")).toHaveCSS("color", await slot(page, "--cf-text"));
  });
}
