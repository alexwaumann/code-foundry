import { expect, test, type Locator, type Page } from "@playwright/test";
import { infoCardOff, mockPost, openApp, openProjectPage, originalProjectsViews, resetMock, row } from "./fixtures";

/**
 * A copy shows where it was pressed: what only the real theme CSS shows is the check's
 * colour, the success slot, in both schemes. The check, its name and its timing:
 * src/components/copy/CopyButton.test.tsx; no toast, and a menu's copy that keeps its
 * toast: ThreadInfoCard.test.tsx and menus.test.ts.
 */

test.beforeEach(async () => {
  await resetMock();
  await infoCardOff();
});

const card = (page: Page) => page.getByTestId("thread-info-card");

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

/** A thread with the info card open (its branch row). */
async function openCard(page: Page): Promise<void> {
  const { id } = (await mockPost("thread-info?scenario=single")) as { id: string };
  await openApp(page);
  await row(page, `s:${id}`).click();
  await page.getByTestId("thread-info-toggle").click();
  await expect(card(page)).toBeVisible();
}

const checkColour = (el: Locator) => el.locator("svg[data-copied]").evaluate((svg) => getComputedStyle(svg).color);

for (const scheme of ["dark", "light"] as const) {
  test(`${scheme}: a copy's check is the success colour, on a copy button and on the card's branch row`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    // The original Projects page's copy button, which the app keeps one switch away while the user
    // tries the built-in. It goes with the original.
    await originalProjectsViews();
    await openApp(page);
    await openProjectPage(page, "repo-cf");
    const copy = page.getByTestId("details-copy-path");
    await copy.click();
    await expect(copy).toHaveAttribute("data-copied", "true");
    expect(await checkColour(copy)).toBe(await slot(page, "--cf-success-text"));

    await openCard(page);
    const branch = card(page).getByTestId("ti-branch");
    await branch.click();
    await expect(branch).toHaveAttribute("data-copied", "true");
    expect(await checkColour(branch)).toBe(await slot(page, "--cf-success-text"));
  });
}
