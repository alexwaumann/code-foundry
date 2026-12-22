import { expect, test, type Page } from "@playwright/test";
import { MOCK_TOKEN } from "../playwright.config";
import type { PickerData, RecentDictation } from "../src/api/picker";
import { mockPost, mockUrl, openApp, resetMock } from "./fixtures";

/**
 * The page of the picker of recent dictations (docs/notes/dictation-recent.md) in a real
 * browser: that the second Vite input loads with the app's CSS, a clear page and a theme, and
 * that the list scrolls to the row the arrows reach. What it shows and which key does what is
 * unit-tested in src/picker; the panel itself only exists in the Wails host. SHOTS=<dir> saves
 * the list, a search with no match and the empty picker in both schemes (at 2x).
 */

const MIN = 60_000;
const HOUR = 60 * MIN;
const said: [text: string, app: string, ago: number, seconds: number, fate?: RecentDictation["fate"]][] = [
  ["Can you take a look at the retry change when you get a minute? I think the second attempt still reads the old token, so it fails the same way every time.\n\nNo rush, tomorrow is fine.", "Slack", 2 * MIN, 9.4],
  ["Then add a table test for the race and run it with the detector on.", "Code Foundry", 41 * MIN, 5],
  ["Hi Mara, the numbers for October are in the sheet now. The drop in week three is the holiday.", "Mail", 3 * HOUR, 11, "copied"],
  ["git rebase onto main and force push with lease", "Terminal", 22 * HOUR, 3],
  ["Book the room for Thursday at ten, the small one by the window.", "Notes", 23 * HOUR, 4],
  ["The error says the token expired, but it was made five minutes ago.", "Safari", 24 * HOUR, 6],
  ["Move the standup to half past nine from next week on.", "Calendar", 25 * HOUR, 4],
  ["Reply that we ship on Friday unless the review finds something.", "Mail", 26 * HOUR, 5],
];

function items(now: number): RecentDictation[] {
  return said.map(([text, app, ago, seconds, fate], i) => ({ id: said.length - i, text, app, atMs: now - ago, seconds, fate: fate ?? "pasted" }));
}

async function openPicker(page: Page, over: Partial<PickerData> = {}) {
  await page.setViewportSize({ width: 720, height: 480 });
  await page.goto(`/dictation-picker.html?daemon=${encodeURIComponent(mockUrl)}&token=${MOCK_TOKEN}`);
  await page.waitForFunction(() => window.cfPicker !== undefined);
  const data: PickerData = { round: 1, chord: "alt+shift+v", items: items(Date.now()), ...over };
  await page.evaluate((d) => window.cfPicker?.(d), data);
  await expect(page.getByRole("dialog")).toBeVisible();
}

test.beforeEach(async () => {
  await resetMock();
});

test("draws on a clear page, and the arrows scroll the list to the row they reach", async ({ page }) => {
  await openPicker(page);
  await expect(page.getByRole("combobox")).toBeFocused();
  const box = await page.getByRole("dialog").boundingBox();
  expect(box).toEqual({ x: 40, y: 40, width: 640, height: 400 });
  const colours = await page.evaluate(() => {
    const dialog = document.querySelector('[role="dialog"]');
    return { page: getComputedStyle(document.body).backgroundColor, panel: dialog && getComputedStyle(dialog).backgroundColor };
  });
  expect(colours.page).toBe("rgba(0, 0, 0, 0)");
  expect(colours.panel).not.toBe("rgba(0, 0, 0, 0)");
  const last = page.getByRole("option").last();
  await expect(last).not.toBeInViewport({ ratio: 1 });
  for (let i = 1; i < said.length; i++) await page.keyboard.press("ArrowDown");
  await expect(last).toHaveAttribute("aria-selected", "true");
  await expect(last).toBeInViewport({ ratio: 1 });
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`picker shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2 });
    test.beforeEach(({ browserName }) => {
      test.skip(!process.env.SHOTS || browserName !== "webkit", "SHOTS=<dir> with WebKit only");
    });
    const shot = async (page: Page, name: string) => {
      // Something behind the clear page, as there is in life.
      await page.evaluate((c) => {
        document.documentElement.style.background = c;
      }, scheme === "dark" ? "#3a4048" : "#d5dae0");
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${String(process.env.SHOTS)}/${name}-${scheme}.png` });
    };

    test("list, no match, empty", async ({ page }) => {
      await openApp(page); // publishes the scheme's theme
      await openPicker(page);
      await shot(page, "picker-list");
      await page.keyboard.type("lighthouse");
      await shot(page, "picker-no-match");
      await openPicker(page, { items: [] });
      await shot(page, "picker-empty");
    });

    test("Settings › Dictation", async ({ page }) => {
      await mockPost("dictation?state=ready&access=granted");
      await openApp(page);
      await page.keyboard.press("Meta+Comma");
      await expect(page.getByTestId("settings-sheet")).toHaveCSS("opacity", "1");
      await page.getByTestId("settings-nav-dictation").click();
      await page.locator('[data-setting="keybindings.dictation.paste-last"]').scrollIntoViewIfNeeded();
      await page.setViewportSize({ width: 1280, height: 900 });
      await shot(page, "settings-dictation");
    });
  });
}
