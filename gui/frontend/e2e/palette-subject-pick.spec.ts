import { expect, test, type Page } from "@playwright/test";
import { invoked, resetMock } from "./fixtures";
import { nativePages } from "./page-port";
import { projectsTab } from "./projectsPages";
import { paneNode } from "./shell";
import { openLayout } from "./shell-pages";

/**
 * The palette's "Title…" rows with the Projects view broken, only what needs the whole app: cmd+k
 * reaches the palette, the pick opens in its place with the keyboard in it, and the command's next
 * prompt follows in the same palette. What is offered where and what is dimmed is vitest
 * (components/palette/CommandPalette.picks.test.tsx); which commands pick is Go's
 * (internal/command pick_test.go, palette_subject_test.go).
 */

const palette = (page: Page) => page.getByTestId("palette");

test.beforeEach(async () => {
  await resetMock();
});

test("with the Projects view broken, Rename Project… picks the project, asks the name and renames it", async ({ page }) => {
  // Every page of a plugin fails to load, the bundled Projects view's too.
  await page.route("**/__cf-pages/**", (route) => route.abort());
  await nativePages(page);
  await openLayout(page, paneNode("p-1", [projectsTab()]), "p-1");
  await expect(page.getByText("The view could not load")).toBeVisible();

  await page.keyboard.press("Meta+k");
  await expect(palette(page)).toHaveAttribute("data-mode", "commands");
  await page.keyboard.type("rename project");
  await expect(palette(page).locator('[data-command^="project.rename"]')).toHaveText([/^Rename Project…/]);
  await page.keyboard.press("Enter");

  await expect(page.getByTestId("goto-pick")).toHaveText("Rename Project");
  await expect(page.getByTestId("goto-input")).toBeFocused();
  await page.keyboard.type("sketches");
  await page.keyboard.press("Enter");

  await expect(palette(page)).toHaveAttribute("data-mode", "args");
  await expect(palette(page).getByRole("combobox")).toBeFocused();
  await page.keyboard.type("drawings");
  await page.keyboard.press("Enter");
  await expect(palette(page)).toHaveCount(0);
  const call = await invoked("project.rename");
  expect(call.args).toEqual({ name: "drawings" });
  expect(call.context).toMatchObject({ activeProjectId: "repo-sk" });
});
