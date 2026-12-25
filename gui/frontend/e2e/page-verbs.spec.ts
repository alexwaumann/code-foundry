import { expect, test } from "@playwright/test";
import { emit, invokeAs, openApp, openStreams, resetMock, row, threadPrompt } from "./fixtures";

// The intents behind the page verbs: composer.stage (UiIntent.StageComposer),
// settings.open --page and --setting (ShowView "settings.<page>") and project.add without a
// folder (ShowView "project.add"), as the daemon sends them.

test.beforeEach(async () => {
  await resetMock();
});

// composer.stage's text on a new line after what is there, files attached, a send under way waited
// for, the keyboard staying where it is for another thread: src/stores/composerStaged.test.ts. Who
// may stage what: internal/command's TestComposerStage. Here only the real editor and the window.
test("composer.stage fills the shown thread's prompt, which takes the keyboard", async ({ page }) => {
  await openApp(page);
  await row(page, "s:s-6").click();
  const prompt = threadPrompt(page);
  await expect(prompt).toBeVisible();
  // The daemon counts the thread as shown once its Watch is open.
  await expect.poll(async () => (await openStreams())["ThreadService/WatchThread"] ?? 0).toBe(1);
  const res = await invokeAs("", "composer.stage", { thread: "s-6", text: "Add my first project" });
  expect(JSON.parse(res.resultJson)).toEqual({ shown: true, threadId: "s-6" });
  await expect(prompt).toHaveText("Add my first project");
  await expect(prompt).toBeFocused();
});

test("composer.stage for a thread no window shows is held until one does, past a reload", async ({ page }) => {
  await openApp(page);
  const res = await invokeAs("", "composer.stage", { thread: "s-6", "quote-file": "src/a.ts", "quote-lines": "3", "quote-text": "const a = 1;", text: "Why?" });
  expect(JSON.parse(res.resultJson)).toEqual({ shown: false, threadId: "s-6" });
  await page.reload();
  await row(page, "s:s-6").click();
  const prompt = threadPrompt(page);
  for (const line of ["src/a.ts:3", "> const a = 1;", "Why?"]) await expect(prompt.getByText(line, { exact: true })).toBeVisible();
});

// settings.open --page opening Settings on that page, and moving an open one: src/stores/views.test.ts ("settings.<page>" opens settings on that page…); the nav's current page follows settingsPage in src/components/settings/SettingsPage.test.tsx.

// Which page, and trying again until the row is drawn: src/stores/views.test.ts. Here the real scroll and focus.
test("settings.open --setting scrolls to the setting's row and focuses its control", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 640 });
  await openApp(page);
  expect(await emit({ showView: { name: "settings.layout", params: { setting: "layout.threads_open_as" } } })).toBe(1);
  await expect(page.getByTestId("settings-page")).toBeVisible();
  const trigger = page.locator('[data-setting="layout.threads_open_as"]').getByRole("combobox");
  await expect(trigger).toBeFocused();
  await expect(trigger).toBeInViewport();
});

// project.add without a folder opening the Add Project dialog on Local folder: src/stores/views.test.ts ("project.add" opens the Add Project dialog…) and src/components/addproject/AddProjectDialog.test.tsx.

// A project added in the dialog project.add opened leaves the window where it is:
// src/stores/addProject.test.ts ("opened to stay"); the path focused on open and Enter adding:
// src/components/addproject/AddProjectDialog.test.tsx.
