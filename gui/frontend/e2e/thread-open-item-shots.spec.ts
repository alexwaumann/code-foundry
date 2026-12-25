import { expect, test } from "@playwright/test";
import { invokeAs, mockPost, openApp, resetMock, row } from "./fixtures";

/**
 * thread.open --item: screenshots only (the behaviour is thread-open-item.spec.ts's). SHOTS=<dir>
 * saves the thread pane of the mock's "long" thread opened as before, at the bottom, and opened
 * at its fifth message, in both schemes (WebKit, 1280x800 at 2x).
 */

test.beforeEach(async () => {
  await resetMock();
  await mockPost("thread?state=long");
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`thread.open --item shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.beforeEach(({ browserName }) => {
      test.skip(!process.env.SHOTS || browserName !== "webkit", "SHOTS=<dir> with WebKit only");
    });

    test("the thread opened, then opened at its fifth message", async ({ page }) => {
      await openApp(page);
      await row(page, "s:s-1").click();
      expect((await invokeAs("", "thread.open", { thread: "s-r1" })).ok).toBe(true);
      const pane = page.getByTestId("thread-pane");
      await expect(pane.getByText("Answer 40:", { exact: false })).toBeVisible();
      await page.screenshot({ path: `${String(process.env.SHOTS)}/before-thread-open-${scheme}.png` });
      expect((await invokeAs("", "thread.open", { thread: "s-r1", item: "#17" })).ok).toBe(true);
      // Settled: the message's row under the list's top room.
      const timeline = page.getByTestId("thread-timeline");
      const gap = () => timeline.evaluate((list) => {
        const el = Array.from(list.querySelectorAll("[data-index]")).find((r) => r.textContent.includes("Question 5:"));
        return el ? Math.round(el.getBoundingClientRect().top - list.getBoundingClientRect().top) : null;
      });
      await expect.poll(gap).toBe(16);
      await page.screenshot({ path: `${String(process.env.SHOTS)}/after-thread-open-item-${scheme}.png` });
    });
  });
}
