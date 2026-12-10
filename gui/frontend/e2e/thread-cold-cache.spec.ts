import { expect, test, type Page } from "@playwright/test";
import { mockPost, openApp, resetMock, row } from "./fixtures";

/**
 * The cold-cache note of a rendered thread's composer
 * (docs/notes/rendered-threads-cold-cache.md) over the mock's "Fix stale PR badge"
 * (25.7K tokens of context, answered by claude-opus-4-8, last result 2 minutes ago, TTL
 * 1 h).
 */

test.beforeEach(async () => {
  await resetMock();
});

const NOTE = "Cache expired · the next message re-reads 25.7K tokens (~$0.26)";

async function openThread(page: Page, scheme: "dark" | "light"): Promise<void> {
  await page.emulateMedia({ colorScheme: scheme });
  await mockPost("thread?state=idle");
  await openApp(page);
  await row(page, "s:s-r1").click();
  await expect(page.getByTestId("thread-pane")).toBeVisible();
  await expect(page.getByTestId("thread-timeline").locator("[data-row-type]").first()).toBeVisible();
}

const note = (page: Page) => page.getByTestId("thread-composer").getByTestId("thread-cold-cache");

// The note showing at once when a thread update says the cache expired, a send starting or Claude
// working hiding it, and a fresh result keeping it hidden: unit-tested in
// src/components/thread/ColdCacheNote.test.tsx and src/lib/coldCache.test.ts. Left here: its place
// inside the card, above the real editor.
test("dark: an expired cache's note sits in the card above the prompt", async ({ page }) => {
  await openThread(page, "dark");
  await mockPost("thread/cache?id=s-r1&ago=3660");
  await expect(note(page)).toHaveText(NOTE);
  const n = await note(page).boundingBox();
  const editor = await page.getByTestId("thread-composer").locator('[contenteditable="true"]').boundingBox();
  expect(n && editor && n.y + n.height <= editor.y + 1).toBe(true);
});

// The note on the composer's own timer, and hidden by a pending prompt: unit-tested in
// src/components/thread/ColdCacheNote.test.tsx.
