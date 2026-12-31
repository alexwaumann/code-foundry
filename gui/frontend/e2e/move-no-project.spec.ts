import { expect, test, type Page } from "@playwright/test";
import { mockPost, openApp, resetMock, row, threadPrompt, threadsOpenAsTabs } from "./fixtures";
import { openHeaderMenu } from "./shell-threads";

// Moving a No project thread into a project, against the mock's thread.move. The steps, the request
// each choice builds, the menu items, the moving crumb, the refusal and Enter:
// src/components/thread/MovePicker.test.tsx, src/lib/move.test.ts and ThreadMenuItems.test.tsx. What
// is left: the dialog from the crumb, the keyboard surviving a closing menu or palette, and a whole
// move over the mock's streams, and where the keyboard goes when the crumb's trigger unmounts. In the
// shell the crumb's place is the thread header's No project chip (ThreadHeader PlaceChip) and the
// title menu is the header's one menu.

test.beforeEach(async () => {
  await resetMock();
  // A spec about thread tabs: a reset is a new home, on Panes.
  await threadsOpenAsTabs();
});

async function homeThread(): Promise<string> {
  const { id } = (await mockPost("thread-info?scenario=home")) as { id: string };
  return id;
}

/** The move dialog from the header's No project chip (the shell's place for the crumb), then a whole move. */
async function moveFromPicker(page: Page, id: string): Promise<void> {
  const picker = page.getByTestId("move-picker");
  await expect(picker).toBeVisible();
  await expect(page.getByTestId("thread-header-place")).toContainText("No project");
  await expect(page.getByTestId("move-filter")).toBeFocused();

  // Filter, Enter picks the row; ⌘Enter moves (the setting's default: the project folder).
  await page.keyboard.type("code-f");
  await page.keyboard.press("Enter");
  await expect(picker.locator("[data-picked]")).toContainText("code-foundry");
  await expect(picker).toBeVisible();
  await mockPost("thread/move-delay?ms=1500");
  await page.keyboard.press("Meta+Enter");
  await expect(picker).toHaveCount(0);
  // The trigger went with the dialog: the thread's prompt has the keyboard, and typing lands there.
  await expect(threadPrompt(page)).toBeFocused();

  // Landed: renamed (its tab is the title), the header shows the branch, the row names the
  // project, the timeline has the note.
  await expect(page.getByTestId("thread-header-branch")).toBeVisible();
  await expect(page.getByTestId("thread-header-place")).toHaveCount(0);
  await expect(page.locator('[data-testid="shell-tab"][data-kind="thread"][data-active]')).toContainText("Fix the login redirect");
  await expect(row(page, `s:${id}`)).toContainText("code-foundry");
  await expect(page.getByText(/Moved this thread to code-foundry/)).toBeVisible();
}

test("the sidebar row's Move to project… opens the thread and the move dialog; a move lands over the streams", async ({ page }) => {
  const id = await homeThread();
  await openApp(page);
  await row(page, `s:${id}`).click({ button: "right" });
  await page.getByTestId("menu-move").click();
  await moveFromPicker(page, id);
});

test("the palette's Move Thread and the title menu's Move to project… open the picker after they close; Esc closes it", async ({ page }) => {
  const id = await homeThread();
  await openApp(page);
  await row(page, `s:${id}`).click();
  // The opened tab takes the keyboard into its prompt once drawn: the palette opens after that.
  await expect(threadPrompt(page)).toBeFocused();
  await page.keyboard.press("Meta+k");
  await page.keyboard.type("Move Thread to a Project");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("palette")).toHaveCount(0);
  await expect(page.getByTestId("move-filter")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("move-picker")).toHaveCount(0);

  // The header's one menu (the shell's title menu).
  const menu = await openHeaderMenu(page);
  await menu.getByTestId("menu-move").click();
  await expect(page.getByTestId("move-filter")).toBeFocused();
  await expect(page.getByTestId("thread-crumb-move")).toHaveAttribute("aria-expanded", "true");
});

test("a refused move leaves the keyboard in the thread's prompt", async ({ page }) => {
  const id = await homeThread();
  await openApp(page);
  await row(page, `s:${id}`).click();
  await page.getByTestId("thread-crumb-move").click();
  await page.keyboard.type("code-f");
  await page.keyboard.press("Enter");
  await mockPost("thread/move-delay?ms=300");
  await mockPost("thread/move-fail?message=set_cwd refused");
  await page.keyboard.press("Meta+Enter");
  await expect(page.getByTestId("move-picker")).toHaveCount(0);
  await expect(page.getByTestId("thread-header-place")).toContainText("No project");
  await expect(threadPrompt(page)).toBeFocused();
  await page.keyboard.type("still here");
  await expect(threadPrompt(page)).toContainText("still here");
});
