import { fromBinary } from "@bufbuild/protobuf";
import { expect, test, type Page } from "@playwright/test";
import { InvokeCommandRequestSchema } from "../src/gen/codefoundry/v1/command_pb";
import { composeProject, openApp, resetMock } from "./fixtures";

/**
 * The composer's place box under its heading, which opens the project switcher (a single
 * pick over the workspace and project rows), and "or work without a project" under it. The
 * project set itself (chips, primary, workspaces) is project-sets.spec.ts; the "or pick"
 * line on No project is composer-place.spec.ts.
 */

test.beforeEach(async () => {
  await resetMock();
});

const heading = (page: Page) => page.getByTestId("composer-heading");
const trigger = (page: Page) => page.getByTestId("composer-project-trigger");
const list = (page: Page) => page.getByTestId("composer-project-list");
/** The prompt as the draft stores it. */
const prompt = (page: Page) => page.getByTestId("composer-prompt");

// The box's name and popup, the rows (no headings, no hints, the source line, no No project), the current target
// checked, a project row as the whole set with the draft kept, and thread.new's args: unit-tested in
// src/components/compose/ComposerSets.test.tsx. What stays: where the box and the list sit, and focus.
test("the place box: centred under the heading, its list centred under it; a project row closes it and the prompt takes focus", async ({ page }) => {
  await openApp(page);
  await composeProject(page, 1);
  await expect(heading(page)).toHaveText("What should we work on?");
  const centre = (b: { x: number; width: number }) => b.x + b.width / 2;
  await expect
    .poll(async () => {
      const [h, t] = await Promise.all([heading(page).boundingBox(), trigger(page).boundingBox()]);
      if (!h || !t) return null;
      return { centre: Math.abs(centre(h) - centre(t)) <= 1, below: t.y > h.y + h.height };
    })
    .toEqual({ centre: true, below: true });
  await trigger(page).click();
  await expect(list(page)).toBeVisible();
  await expect(page.getByPlaceholder("Switch to a workspace or project…")).toBeFocused();
  await expect
    .poll(async () => {
      const [t, l] = await Promise.all([trigger(page).boundingBox(), list(page).boundingBox()]);
      if (!t || !l) return null;
      return { centre: Math.round(Math.abs(centre(t) - centre(l))) <= 1, gap: Math.round(l.y - (t.y + t.height)) };
    })
    .toEqual({ centre: true, gap: 8 });
  await page.keyboard.type("ghostty");
  await page.keyboard.press("Enter");
  await expect(list(page)).toHaveCount(0);
  await expect(page.getByTestId("composer-input")).toBeFocused();
  await expect(page.getByTestId("composer-project-name")).toHaveText("ghostty-playground");
});

test("the box and the link are Tab stops before the chips; Enter/Space open the box, Esc closes it and the prompt takes focus", async ({ page }) => {
  await openApp(page);
  await composeProject(page, 1);
  await page.keyboard.type("Keep me");

  // Prompt ← the collision banner's "Use a new branch" (s-1 runs in code-foundry's folder) ← Add project ← the link ← the box.
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByTestId("composer-collision-new-branch")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByTestId("composer-add-project")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByTestId("composer-without-project")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(trigger(page)).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(page.getByPlaceholder("Switch to a workspace or project…")).toBeFocused();
  await page.keyboard.type("dot");
  await page.keyboard.press("Escape");
  await expect(list(page)).toHaveCount(0);
  await expect(page.getByTestId("composer-input")).toBeFocused();
  await expect(page.getByTestId("composer-project-name")).toHaveText("code-foundry");

  // Space opens it too, unfiltered again; a click away closes it onto the prompt as well.
  for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+Tab");
  await expect(trigger(page)).toBeFocused();
  await page.keyboard.press("Space");
  await expect(page.getByPlaceholder("Switch to a workspace or project…")).toHaveValue("");
  await page.getByTestId("composer-heading").click({ position: { x: 4, y: 4 } });
  await expect(list(page)).toHaveCount(0);
  await expect(page.getByTestId("composer-input")).toBeFocused();
  await expect(page.getByTestId("composer-project-name")).toHaveText("code-foundry");
  await expect(prompt(page)).toHaveAttribute("data-value", "Keep me");
});

// The window is slow to hear back from the daemon (a loaded machine): the new composer is on screen
// before composer.open's answer, and the user picks another project in it. The pick stays.
test("a project picked in the new composer before composer.open's answer arrives stays picked", async ({ page }) => {
  let release: () => void = () => undefined;
  const answered = new Promise<void>((go) => (release = go));
  await page.route(/\.CommandService\/Invoke$/, async (route) => {
    const body = route.request().postDataBuffer();
    if (!body || fromBinary(InvokeCommandRequestSchema, body).name !== "composer.open") return route.continue();
    const res = await route.fetch();
    await answered;
    await route.fulfill({ response: res });
  });
  await openApp(page);
  await composeProject(page, 1);
  await trigger(page).click();
  await page.keyboard.type("ghostty");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("composer-project-name")).toHaveText("ghostty-playground");
  const done = page.waitForEvent("requestfinished", (r) => r.url().endsWith(".CommandService/Invoke") && fromBinary(InvokeCommandRequestSchema, r.postDataBuffer() ?? new Uint8Array()).name === "composer.open");
  release();
  await done;
  // A draft started after the answer is in the layout after anything the answer made the window send.
  await page.keyboard.type("Keep me");
  await expect(page.getByTestId("draft-label")).toHaveText("Keep me");
  await expect(page.getByTestId("composer-project-name")).toHaveText("ghostty-playground");
});

// "or work without a project" moving the draft and a project row moving it back: unit-tested in src/components/compose/ComposerSets.test.tsx.

test("taking a project out drops its skill tags at once, and cmd+z puts them back; the rest stays", async ({ page }) => {
  await openApp(page);
  await composeProject(page, 1);
  await page.getByTestId("composer-add-project").click();
  await page.getByTestId("composer-add-project-list").getByRole("option").filter({ hasText: "sketches" }).click();
  await page.getByTestId("composer-input").click();
  // code-foundry's /deploy, sketches' /deploy (second in the card), the user's /commit. Until
  // sketches' skills are read the card shows code-foundry's alone and Enter waits: each key
  // waits for the card a person would see.
  const groups = page.getByTestId("completion-group");
  const labels = page.getByTestId("completion-label");
  await page.keyboard.type("/deploy");
  await expect(groups).toHaveText(["code-foundry", "sketches"]);
  await page.keyboard.press("Enter");
  await page.keyboard.type("/deploy");
  await expect(groups).toHaveText(["code-foundry", "sketches"]);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/commit");
  await expect(labels.first()).toHaveText("/commit");
  await page.keyboard.press("Enter");
  const CF = "[/deploy](cf-skill://repo-cf/deploy)";
  const SK = "[/deploy](cf-skill://repo-sk/deploy)";
  const USER = "[/commit](cf-skill://~/commit)";
  await expect(prompt(page)).toHaveAttribute("data-value", `${CF} ${SK} ${USER} `);

  // The toast's words and its Undo: unit-tested in src/stores/compose.test.ts.
  await page.getByRole("button", { name: "Remove code-foundry" }).click();
  await expect(page.getByTestId("confirm-dialog")).toHaveCount(0);
  await expect(page.getByText("Took out a mention of code-foundry", { exact: true })).toBeVisible();
  await expect(page.getByTestId("composer-project-name")).toHaveText("sketches");
  // sketches stays, so its tag stays; the user's skill always does.
  await expect(prompt(page)).toHaveAttribute("data-value", `${SK} ${USER}`);
  await expect(page.getByTestId("prompt-tag")).toHaveText(["/deploy", "/commit"]);
  // The prompt has the keyboard again, and its cmd+z is the toast's while nothing was typed.
  await expect(page.getByTestId("composer-input")).toBeFocused();
  await page.keyboard.press("Meta+z");
  await expect(prompt(page)).toHaveAttribute("data-value", `${CF} ${SK} ${USER} `);
  await expect(page.getByRole("button", { name: "Remove code-foundry" })).toBeVisible();
});
