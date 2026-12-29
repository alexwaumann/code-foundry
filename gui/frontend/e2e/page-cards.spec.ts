import { expect, test } from "@playwright/test";
import { CF, infoCardOff, invokeAs, mockPost, openApp, resetMock, row, SHOWN_PAGE } from "./fixtures";
import { nativePages } from "./page-port";
import { paneWith } from "./shell-surfaces";

for (const theme of ["dark", "light"] as const) {
  test(`the cards of a page, a document and images are as high as each other in ${theme}`, async ({ page }) => {
    await resetMock();
    await infoCardOff();
    await mockPost("thread?state=idle");
    await page.emulateMedia({ colorScheme: theme });
    await nativePages(page);
    await openApp(page);
    await row(page, "s:s-r1").click();
    const attached: Record<string, string>[] = [
      { path: `${CF}/docs/hello.html`, title: "Release checklist", icon: "checklist", description: "Owners and rollout milestones" },
      { path: `${CF}/README.md`, title: "Release notes" },
      { path: `${CF}/docs/shots/shot-1.png\n${CF}/docs/shots/shot-2.png`, title: "Before and after" },
    ];
    for (const fields of attached) {
      const result = await invokeAs("s-r1", "artifact.attach", { again: "true", ...fields });
      expect(result.ok, result.message).toBe(true);
    }
    const cards = page.getByTestId("thread-html-row");
    await expect(cards).toHaveCount(3);
    await expect(cards.first().locator(".lucide-list-checks")).toBeVisible();
    await expect(cards.last()).toBeInViewport();
    const heights = await cards.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
    expect(new Set(heights).size).toBe(1);
    await expect(page.getByTestId("thread-html-lightbox")).toHaveCount(0);
    if (process.env.SHOTS) await page.screenshot({ path: `/tmp/page-cards-${theme}.png`, animations: "disabled" });

    // A document and images open as tabs beside the thread, a page over the conversation.
    await cards.nth(1).click();
    await expect(paneWith(page, "file")).toBeVisible();
    await cards.last().click();
    await expect(page.frameLocator(SHOWN_PAGE).locator(".gallery-tile")).toHaveCount(2);
    await expect(page.getByTestId("thread-html-lightbox")).toHaveCount(0);
    await cards.first().focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("thread-html-lightbox")).toBeVisible();
  });
}
