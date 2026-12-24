import { expect, test, type Page } from "@playwright/test";
import { invocations, mockPost, mockUrl, openApp, openStreams, resetMock } from "./fixtures";

test.beforeEach(async () => {
  await resetMock();
});

function indicator(page: Page) {
  return page.getByTestId("update-indicator");
}

function dialog(page: Page) {
  return page.getByTestId("update-dialog");
}

async function paletteRun(page: Page, name: string) {
  await page.keyboard.press("Meta+k");
  const item = page.getByTestId("palette").locator(`[data-command="${name}"]`);
  await expect(item).toBeVisible();
  await item.click();
}

/**
 * Makes thread activity deterministic: s-1 alternates busy/idle in the mock, so park it on
 * a finished turn (that sticks; a restart does not cut it off), stop the settling s-5/s-6,
 * then add `busy` threads that stay busy. s-2 keeps waiting on a permission prompt: a
 * restart cuts it off too ("waiting on you").
 */
async function settleThreads(busy: number): Promise<void> {
  await mockPost("thread/status?id=s-1&status=attention&reason=finished");
  for (const id of ["s-5", "s-6"]) await mockPost(`thread/stop?id=${id}&reason=idle&code=0&status=idle`);
  if (busy > 0) await mockPost(`threads?project=repo-cf&count=${String(busy)}&status=busy&prefix=Job`);
}

// Up to date (Check again, Checked just now, the repo, × as the only close): src/components/update/UpdateDialog.test.tsx.
test("up to date: no chip, and the update source rides the one events stream", async ({ page }) => {
  await openApp(page);
  await expect(page.getByTestId("daemon-status")).toBeVisible();
  await expect(indicator(page)).toHaveCount(0);
  expect((await openStreams())["UpdateService/Watch"]).toBeUndefined();
});

// Check for Updates finding a release (the dialog, the chip, Later): src/components/update/UpdateDialog.test.tsx;
// the palette's app.update opening the dialog and the re-list on a new state: src/stores/update.test.ts;
// the "Download v0.2.0" title is the daemon's (internal/command/commands_app_test.go).

// Downloading, the busy-thread list (live), Install and restart now: unit-tested in src/components/update/UpdateDialog.test.tsx.

test("a check downloads at once; a failed automatic download falls back to Download; Install and restart now", async ({ page }) => {
  await openApp(page);
  await settleThreads(0);
  await mockPost("thread/stop?id=s-2&reason=idle&code=0");
  await mockPost("update/latest?version=v0.2.0");
  // The automatic download fails: back to available, with the Download button.
  await mockPost("update/fail?reason=download%20failed");
  await paletteRun(page, "app.update");
  const d = dialog(page);
  await expect(d).toHaveAttribute("data-variant", "downloading");
  const updates = async () => (await invocations()).filter((i) => i.name === "app.update").length;
  // The check found the release and started its download: one app.update.
  expect(await updates()).toBe(1);
  await expect(d).toHaveAttribute("data-variant", "available", { timeout: 8000 });
  await d.getByTestId("update-download").click();
  expect((await invocations()).at(-1)?.name).toBe("app.update");
  expect(await updates()).toBe(2);

  // The download stages the release; the progress line follows the installer's output.
  await expect(d).toHaveAttribute("data-variant", "downloading");
  await expect(d.getByTestId("update-progress")).toHaveText(/^==> (downloading|verifying|unpacking|downloaded)/);
  await expect(d.getByTestId("update-download")).toHaveCount(0);

  await expect(d).toHaveAttribute("data-state-name", "downloaded", { timeout: 8000 });
  await expect(d).toHaveAttribute("data-variant", "readyIdle");
  // The ready dialog's words, its buttons and the chip: src/components/update/UpdateDialog.test.tsx.
  await expect(indicator(page)).toHaveAttribute("data-kind", "downloaded");
  // Nothing installed yet: the daemon still runs v0.1.0.
  expect(await (await fetch(`${mockUrl}/__mock/update`)).json()).toMatchObject({ state: "DOWNLOADED", current: "v0.1.0", target: "v0.2.0", restarts: 0 });

  // The palette's app.restart says what it will do.
  await d.getByTestId("update-later").click();
  await page.keyboard.press("Meta+k");
  await expect(page.getByTestId("palette").locator('[data-command="app.restart"]')).toContainText("Install v0.2.0 and Restart");
  await page.keyboard.press("Escape");

  await indicator(page).click();
  // Installing and restarting, and app.restart run confirmed: src/components/update/UpdateDialog.test.tsx.
  await d.getByTestId("update-restart").click();
  await expect(page.getByTestId("confirm-dialog")).toHaveCount(0);
  // The mock comes back as the installed version.
  await expect(indicator(page)).toHaveCount(0);
  expect(await (await fetch(`${mockUrl}/__mock/update`)).json()).toMatchObject({ state: "IDLE", current: "v0.2.0", restarts: 1 });
});

// Installed with a thread stopped while waiting (not cut off): unit-tested in src/components/update/UpdateDialog.test.tsx.

// app.update from the palette opening the dialog and downloading: src/stores/update.test.ts; its chip:
// src/components/update/UpdateDialog.test.tsx.

// app.restart asking first: its message is the daemon's (internal/command/commands_app_test.go); the confirm flow is src/stores/commands.test.ts and src/components/confirm/ConfirmDialog.test.tsx.

// A failed download and Try again: unit-tested in src/components/update/UpdateDialog.test.tsx.

// Dev builds saying updates are off, and a check's refusal in the dialog: src/components/update/UpdateDialog.test.tsx ("disabled: …").

// Forty busy threads in a ready dialog: the heading and every row are unit-tested in
// src/components/update/UpdateDialog.test.tsx; here, that the list scrolls and the buttons stay in
// the window, at a usual size and at the window's minimum (gui/windowframe.go: 940 by 500).
test("many busy threads: the list scrolls and the buttons stay on screen", async ({ page }) => {
  await openApp(page);
  await settleThreads(40);
  await mockPost("update/latest?version=v0.2.0");
  await paletteRun(page, "app.update");
  const d = dialog(page);
  await expect(d).toHaveAttribute("data-variant", "readyBusy", { timeout: 8000 });
  for (const size of [
    { width: 1280, height: 800 },
    { width: 940, height: 500 },
  ]) {
    await page.setViewportSize(size);
    for (const id of ["update-restart", "update-later"]) {
      const box = await d.getByTestId(id).boundingBox();
      if (!box) throw new Error(`${id} has no box at ${String(size.height)}`);
      expect(box.y, `${id} at ${String(size.height)}`).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height, `${id} at ${String(size.height)}`).toBeLessThanOrEqual(size.height);
    }
    const list = d.getByTestId("update-busy-list");
    expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  }
});

// Which versions are too old, and the dialog's words: src/lib/update.test.ts and src/stores/update.test.ts.
// Here, the whole way: the ping's version, the window's own from its host, and app.restart.
test("a daemon that is too old for the window: the dialog opens by itself, and Restart now ends it", async ({ page }) => {
  await settleThreads(0);
  await mockPost("thread/stop?id=s-2&reason=idle&code=0");
  await mockPost("update/old-daemon?version=v0.28.0");
  // The host: AppService.Info by its id in bindings/, and nothing for any other call.
  await page.route("**/wails/runtime", async (route) => {
    const info = route.request().postData()?.includes("3943185810");
    await route.fulfill({ json: info ? { version: "v0.30.0", menuCommands: [] } : null });
  });
  await openApp(page);
  const d = dialog(page);
  await expect(d).toHaveAttribute("data-variant", "partlyApplied");
  await expect(d).toContainText("The app is on v0.30.0 but the daemon is still on v0.28.0; they can’t work together until you restart.");
  await d.getByTestId("update-restart").click();
  await expect(d).toHaveCount(0);
  expect(await (await fetch(`${mockUrl}/__mock/update`)).json()).toMatchObject({ restarts: 1 });
});
