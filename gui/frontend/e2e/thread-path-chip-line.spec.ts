import { expect, test, type Page } from "@playwright/test";
import { infoCardOff, mockPost, openApp, resetMock, row } from "./fixtures";

// A path in a reply shows as text until the daemon confirms the file, then as a chip
// (components/thread/PathChip.tsx). What arrives late may change colour and shape but must not
// move anything: the reply keeps its height when the chips land, in prose, inline code, a list,
// a table, a line that wraps, a relative link, and a bare name found in the checkout. Only a
// browser lays out lines: what becomes a chip is vitest (PathChip.test.tsx).

const REPLY = [
  "The notes are in README.md and the poller starts at src/app.ts, both checked.",
  "",
  "- A list item with README.md in it",
  "- Another with `src/app.ts` as code",
  "",
  "| File | Why |",
  "| --- | --- |",
  "| README.md | the notes |",
  "| `src/app.ts` | the poller |",
  "",
  "A long line that wraps over the width of the pane, with words before the first path README.md and then more words after it, so that the second path src/app.ts lands on a later line, and a few words more to close.",
  "",
  "A relative link: [the app](src/app.ts). The bare name `app.ts` is found in the checkout, and that is all.",
].join("\n");

test.beforeEach(async () => {
  await resetMock();
  await infoCardOff();
});

/** Holds the daemon's answers about files (file.viewable, file.infer) until the returned function is called. */
async function holdFiles(page: Page): Promise<() => void> {
  let release!: () => void;
  const held = new Promise<void>((done) => { release = done; });
  await page.route("**/*", async (route) => {
    const body = route.request().postDataBuffer();
    if (body && (body.includes("file.viewable") || body.includes("file.infer"))) await held;
    await route.fallback();
  });
  return release;
}

async function reply(page: Page) {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await mockPost("thread?state=streaming");
  await openApp(page);
  await row(page, "s:s-r1").click();
  const timeline = page.getByTestId("thread-pane").getByTestId("thread-timeline");
  await expect(timeline.locator("[data-row-type]").first()).toBeVisible();
  await mockPost(`thread/stream?text=${encodeURIComponent(REPLY)}`);
  await mockPost("thread/finish?rest=");
  const text = timeline.getByTestId("thread-text").filter({ hasText: "and that is all" });
  await expect(text).toBeVisible();
  return text;
}

test("a reply keeps its height as its paths become chips", async ({ page }) => {
  const release = await holdFiles(page);
  const text = await reply(page);
  const heights = () => text.evaluate((t) => [t.closest("[data-index]") ?? t, ...t.querySelectorAll("p, li, tr")].map((e) => `${e.tagName} ${String(e.getBoundingClientRect().height)}`));
  await expect(text.getByTestId("path-chip")).toHaveCount(0);
  const before = await heights();
  release();
  await expect(text.getByTestId("path-chip")).toHaveCount(10);
  expect(await heights()).toEqual(before);
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`path chip shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2 });
    test.beforeEach(({ browserName }) => {
      test.skip(!process.env.SHOTS || browserName !== "webkit", "SHOTS=<dir> with WebKit only");
    });

    test("a reply's paths as chips", async ({ page }) => {
      const text = await reply(page);
      await expect(text.getByTestId("path-chip")).toHaveCount(10);
      await text.screenshot({ path: `${String(process.env.SHOTS)}/path-chips-${scheme}.png` });
    });
  });
}
