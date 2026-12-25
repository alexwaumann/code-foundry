import { expect, test, type Page } from "@playwright/test";
import { appPath, invocations, mockUrl, resetMock, threadsOpenAsTabs } from "./fixtures";

/**
 * A draft's attachments across a restart, what only a browser shows: a real paste, the page
 * reloading, the tile and chip back from the daemon's file, and the send. What is stored, ids,
 * attachment-only drafts, a file gone, a stage under way and a restart's save:
 * src/shell/composerDrafts.test.ts, src/stores/composeStaging.test.ts.
 */

/** A 1x1 transparent PNG. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");

type Tab = Record<string, unknown> & { id: string };

/** One space, "Main", with one pane of these tabs. */
async function seed(tabs: Tab[], active: string): Promise<void> {
  const spaces = [{ id: "sp-main", name: "Main", root: { t: "pane", id: "p-1", tabs, active }, focus: "p-1", mru: [], drafts: [] }];
  const state = { v: 1, spaces, current_space: "sp-main", default_space: "sp-main", threads: {} };
  const res = await fetch(`${mockUrl}/__mock/layout`, { method: "POST", body: JSON.stringify(state) });
  expect(res.ok).toBe(true);
}

async function openShell(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`${appPath}&shell=1`);
  await expect(page.getByTestId("shell-grid")).toBeVisible();
  await expect(page.locator("[data-shell-list]")).toBeVisible();
}

/** Pastes an image into the prompt the way WebKit delivers a clipboard image. */
async function pasteImage(page: Page, name: string): Promise<void> {
  await page.getByTestId("composer-input").evaluate(
    (el, [file, bytes]) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(bytes as number[])], file, { type: "image/png" }));
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    },
    [name, [...PNG]] as const,
  );
}

async function staged(): Promise<{ path: string; name: string }[]> {
  const res = await fetch(`${mockUrl}/__mock/attachments`);
  return (await res.json()) as { path: string; name: string }[];
}

/**
 * The window's stored drafts (shell/composerDrafts.ts) list the file in a draft's record: it was
 * staged and kept. Not its name in the text: the chip has it before the stage answers, and a
 * reload then cuts the stage off.
 */
async function kept(page: Page, name: string): Promise<void> {
  const listed = () =>
    page.evaluate((n) => {
      const doc = JSON.parse(localStorage.getItem("code-foundry.shellDrafts") ?? "{}") as { records?: { texts?: Record<string, { attachments?: { name: string }[] }> } };
      return Object.values(doc.records?.texts ?? {}).some((r) => r.attachments?.some((a) => a.name === n) === true);
    }, name);
  await expect.poll(listed).toBe(true);
}

test.beforeEach(async () => {
  await resetMock();
  await threadsOpenAsTabs();
});

test("a pasted image survives a reload: its tile and chip come back and the message sends with it", async ({ page }) => {
  await seed([{ id: "t-c", kind: "compose", params: { project: "repo-cf" } }], "t-c");
  await openShell(page);
  await page.getByTestId("composer-input").click();
  await page.keyboard.type("Match this ");
  await pasteImage(page, "shot.png");
  await expect(page.getByTestId("prompt-chip")).toHaveCount(1);
  await kept(page, "shot.png");

  await page.reload();
  await expect(page.locator("[data-shell-list]")).toBeVisible();
  const tile = page.getByTestId("attachment");
  await expect(tile).toHaveCount(1);
  await expect(tile.locator("img")).toHaveAttribute("src", /^blob:/);
  const chip = page.getByTestId("prompt-chip");
  await expect(chip).toHaveAttribute("aria-label", "Image attachment, shot.png, 1 KB");
  await expect(chip.locator("img")).toHaveAttribute("src", /^blob:/);

  await page.getByTestId("composer-input").click();
  await page.keyboard.press("Enter");
  const [up, ...more] = await staged();
  expect(more).toEqual([]);
  await expect.poll(async () => (await invocations()).find((i) => i.name === "thread.new")?.args.attachments).toBe(up?.path);
  expect((await invocations()).find((i) => i.name === "thread.new")?.args.prompt).toBe(`Match this [Image: shot.png; ref=${up?.path ?? ""}]`);
});
