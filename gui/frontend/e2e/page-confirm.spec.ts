import { expect, test, type Page } from "@playwright/test";
import { CF, invocations, mockPost, openApp, resetMock, row } from "./fixtures";

/**
 * A page's question, where only a real frame shows it: where the focus lands, when Change
 * comes on, and whether the app sees the user in the frame. The rules behind them are in
 * src/stores/bridgeHost.test.ts, src/stores/confirm.test.ts and
 * src/components/confirm/ConfirmDialog.test.tsx.
 */

test.beforeEach(async () => {
  await resetMock();
});

const card = (page: Page) => page.getByTestId("thread-html-lightbox");
const doc = (page: Page) => card(page).frameLocator('[data-testid="thread-html-lightbox-frame"]');
const dialog = (page: Page) => page.getByTestId("confirm-dialog");

async function openBridgeThread(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1300, height: 900 });
  await mockPost("thread?state=bridge");
  await mockPost(`page?path=${encodeURIComponent(`${CF}/docs/bridge.html`)}&artifact=generated-bridge`);
  // The page's Archive asks only because s-1 is mid-turn: the daemon asks nothing of a thread
  // putting itself away mid-turn (waitsForTurn), so the page archives another thread.
  await mockPost("thread/status?id=s-1&status=busy");
  await mockPost("thread/hold?id=s-1");
  await openApp(page);
  await row(page, "s:s-r1").click();
  await page.getByTestId("thread-html-row").first().click();
  await expect(card(page)).toBeVisible();
  await expect(doc(page).locator("body")).toHaveAttribute("data-ready", "1");
}

const ranConfirmed = async (): Promise<boolean> => (await invocations()).some((i) => i.name === "thread.archive" && i.confirmed);

/** WCAG relative luminance of a computed `rgb(…)` colour. */
const luminance = (colour: string): number => {
  const [r = 0, g = 0, b = 0] = (colour.match(/[\d.]+/g) ?? []).map(Number).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrast = (a: string, b: string): number => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);

/** A call made by the page's script with no press behind it. */
const callFromPage = (page: Page) =>
  doc(page)
    .locator("body")
    .evaluate(() => {
      void (window as unknown as { cf: { invoke: (name: string, args: object) => Promise<unknown> } }).cf.invoke("thread.archive", { thread: "s-1" });
    });

test("the question opens with no button focused and Change off, so a key meant for the page answers nothing", async ({ page }) => {
  await openBridgeThread(page);
  await doc(page).locator("#archive").click();
  await expect(dialog(page)).toBeFocused();
  await expect(dialog(page).getByTestId("confirm-ok")).toBeDisabled();
  // The theme reads, so the question is in its colours, as every dialog is.
  await expect(dialog(page)).not.toHaveAttribute("data-readable", "fallback");
  await page.keyboard.press("Space");
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  expect(await ranConfirmed()).toBe(false);
});

test("Change comes on after the wait and only then answers", async ({ page }) => {
  await openBridgeThread(page);
  await doc(page).locator("#archive").click();
  const ok = dialog(page).getByTestId("confirm-ok");
  await expect(ok).toBeDisabled();
  await expect(ok).toBeEnabled();
  await ok.click();
  await expect(dialog(page)).toHaveCount(0);
  await expect.poll(ranConfirmed).toBe(true);
});

test("presses in a row keep Change off", async ({ page }) => {
  await openBridgeThread(page);
  // In the page, from the moment Change shows, so a busy machine cannot stretch a gap past the
  // wait: the first one either, which the test's own steps after the dialog opened did. Each
  // press goes to what is really at Change's place: the dialog while Change is off, Change once it is on.
  await page.evaluate(() => {
    const change = () => document.querySelector<HTMLElement>('[data-testid="confirm-dialog"] [data-testid="confirm-ok"]');
    (window as unknown as { presses: Promise<void> }).presses = new Promise<void>((done) => {
      const press = (button: HTMLElement) => {
        let presses = 0;
        const stream = setInterval(() => {
          const box = button.getBoundingClientRect();
          const at = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
          at?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
          at?.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
          (at as HTMLElement | null)?.click();
          if (++presses === 12) {
            clearInterval(stream);
            done();
          }
        }, 150);
      };
      const shown = new MutationObserver(() => {
        const button = change();
        if (!button) return;
        shown.disconnect();
        press(button);
      });
      shown.observe(document.body, { childList: true, subtree: true });
    });
  });
  await doc(page).locator("#archive").click();
  await page.evaluate(() => (window as unknown as { presses: Promise<void> }).presses);
  const ok = dialog(page).getByTestId("confirm-ok");
  await expect(ok).toBeDisabled();
  expect(await ranConfirmed()).toBe(false);
  await expect(ok).toBeEnabled();
});

test("the question stays readable under any theme", async ({ page }) => {
  await openBridgeThread(page);
  // What a theme's pins do (lib/theme.ts): every slot the same colour, text on background.
  await page.evaluate(() => {
    const root = document.documentElement;
    for (const name of [...root.style]) if (name.startsWith("--cf-")) root.style.setProperty(name, "#14181e");
  });
  await doc(page).locator("#archive").click();
  const ok = dialog(page).getByTestId("confirm-ok");
  await expect(ok).toBeEnabled();
  await expect(dialog(page)).toHaveAttribute("data-readable", "fallback");
  const colours = await dialog(page).evaluate((d) => {
    const style = (slot: string) => getComputedStyle(d.querySelector(slot) ?? d);
    const background = getComputedStyle(d).backgroundColor;
    return [
      [style("[data-slot=dialog-title]").color, background],
      [style("[data-slot=dialog-description]").color, background],
      [style("[data-testid=confirm-cancel]").color, background],
      [style("[data-testid=confirm-ok]").color, style("[data-testid=confirm-ok]").backgroundColor],
    ] as [string, string][];
  });
  for (const [text, under] of colours) expect(contrast(text, under)).toBeGreaterThan(4.5);
});

test("a call while the user is on the viewer toolbar opens nothing, even if the page takes the focus", async ({ page }) => {
  await openBridgeThread(page);
  await page.getByTestId("thread-html-close").hover();
  await page.getByTestId("thread-html-close").focus();
  await callFromPage(page);
  await page.waitForTimeout(400);
  await expect(dialog(page)).toHaveCount(0);
  await doc(page)
    .locator("body")
    .evaluate(() => {
      const input = document.createElement("input");
      document.body.append(input);
      input.focus();
    });
  await callFromPage(page);
  await page.waitForTimeout(400);
  await expect(dialog(page)).toHaveCount(0);
  expect((await invocations()).filter((i) => i.name === "thread.archive")).toEqual([]);
});
