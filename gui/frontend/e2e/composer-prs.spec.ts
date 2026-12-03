import { expect, test, type Page } from "@playwright/test";
import { composeProject, invocations, mockPost, openApp, openTooltip, resetMock, row } from "./fixtures";

// Pull request tags after "#" (docs/notes/composer-thread-pr-tags.md,
// docs/notes/known-pull-requests.md): the card lists the pull requests the GUI knows in
// every repository, the draft's own first (the mock's dashboards for
// alexwaumann/code-foundry: #142 and #145 authored, #139 awaiting review, #133 reviewed,
// #138 and #136 merged; its project-wide lists add #137 and #135 merged), by number or
// title, at most five. Only a pick makes a tag: a
// number nothing has stays text and Enter sends; Enter picks only the exact number or a
// row the arrow keys moved to (Tab and a click always pick). Set SHOTS=<dir> for screenshots.

test.beforeEach(async () => {
  await resetMock();
});

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.SHOTS;
  if (dir) await page.screenshot({ path: `${dir}/${name}.png` });
}

const value = (page: Page) => page.getByTestId("composer-prompt").first();
const card = (page: Page) => page.getByTestId("completion-card");
const rows = (page: Page) => card(page).getByTestId("completion-item");
const labels = (page: Page) => card(page).getByTestId("completion-label");
const tags = (page: Page) => page.getByTestId("prompt-tag");
const tip = (page: Page) => page.getByTestId("prompt-tag-tooltip").locator("p");
const newThreads = async () => (await invocations()).filter((i) => i.name === "thread.new").length;

const PR139 = "[#139](cf-pr://alexwaumann/code-foundry/139)";

test("#13: open pull requests first, then merged; #139 + Enter inserts the tag; the send projects owner/repo#N", async ({ page }) => {
  await openApp(page);
  await composeProject(page);
  await page.keyboard.type("review #13");
  await expect(labels(page)).toHaveText(["#139", "#133", "#138", "#137", "#136"]);
  await expect(rows(page).nth(0)).toContainText("feat(thread): JSONL transcript discovery");
  await expect(card(page).getByRole("listbox")).toHaveAttribute("aria-label", "Pull requests");
  await shot(page, "pr-card");

  await page.keyboard.type("9");
  await expect(labels(page)).toHaveText(["#139"]);
  await page.keyboard.press("Enter");
  await expect(card(page)).toHaveCount(0);
  await expect(value(page)).toHaveAttribute("data-value", `review ${PR139} `);
  await expect(tags(page)).toHaveText(["#139"]);
  await expect(tags(page).nth(0)).toHaveAttribute("data-tag-kind", "pr");
  await expect(tags(page).nth(0)).toHaveAttribute("data-state", "open");
  await tags(page).nth(0).hover();
  await expect(tip(page)).toHaveText(["feat(thread): JSONL transcript discovery", "alexwaumann/code-foundry#139"]);
  await shot(page, "pr-tag-tooltip");
  await page.mouse.move(0, 0);

  await page.keyboard.type("and say what is left");
  await page.keyboard.press("Enter");
  await expect.poll(newThreads).toBe(1);
  const args = (await invocations()).at(-1)?.args;
  expect(args?.prompt).toBe("review alexwaumann/code-foundry#139 and say what is left");
  expect(args?.["composer-prompt"]).toBe(`review ${PR139} and say what is left`);
});

test("#13 + Enter sends as typed while #139 is listed", async ({ page }) => {
  await openApp(page);
  await composeProject(page);
  await page.keyboard.type("fixes #13");
  await expect(labels(page)).toHaveText(["#139", "#133", "#138", "#137", "#136"]);
  await page.keyboard.press("Enter");
  await expect.poll(newThreads).toBe(1);
  const args = (await invocations()).at(-1)?.args;
  expect(args?.prompt).toBe("fixes #13");
  expect(args?.["composer-prompt"] ?? "fixes #13").toBe("fixes #13");
});

test("arrow down + Enter inserts the highlighted pull request; Tab inserts the first", async ({ page }) => {
  await openApp(page);
  await composeProject(page);
  await page.keyboard.type("#13");
  await expect(labels(page)).toHaveText(["#139", "#133", "#138", "#137", "#136"]);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(card(page)).toHaveCount(0);
  await expect(value(page)).toHaveAttribute("data-value", "[#133](cf-pr://alexwaumann/code-foundry/133) ");
  await page.keyboard.type("#13");
  await expect(labels(page)).toHaveText(["#139", "#133", "#138", "#137", "#136"]);
  await page.keyboard.press("Tab");
  await expect(value(page)).toHaveAttribute("data-value", `[#133](cf-pr://alexwaumann/code-foundry/133) ${PR139} `);
  await expect.poll(newThreads).toBe(0);
});

// A heading, C#, a bare # and a space stay text: src/lib/completion.test.ts.
test("by title; typing on to a number nothing has closes the card without a word; Escape keeps the text", async ({ page }) => {
  await openApp(page);
  await composeProject(page);
  await page.keyboard.type("#jsonl");
  await expect(labels(page)).toHaveText(["#139"]);
  await expect(rows(page).nth(0).getByTestId("completion-hit")).toHaveText(["JSONL"]);
  await page.keyboard.type("zz");
  await expect(card(page)).toHaveCount(0);
  for (let i = 0; i < "jsonlzz".length; i++) await page.keyboard.press("Backspace");
  await page.keyboard.type("14");
  await expect(labels(page)).toHaveText(["#14", "#142", "#148", "#149", "#145"]);
  await page.keyboard.press("Escape");
  await expect(card(page)).toHaveCount(0);
  await expect(value(page)).toHaveAttribute("data-value", "#14");
});

// Every repository, the draft's own first, the hint across repositories, the project-wide
// lists, branch lists, details, linked pull requests and a composer with no project:
// src/components/compose/usePrSource.test.tsx and src/lib/{knownPrs,tagCandidates}.test.ts.
test("a pull request another thread links and one from another repository, each row naming its repository", async ({ page }) => {
  await mockPost("thread-info?scenario=ws9"); // a thread linking acme/web#1088 and others, which no list the GUI reads holds
  await openApp(page);
  await composeProject(page);
  await page.keyboard.type("#10");
  await expect(labels(page)).toHaveText(["#10", "#1088"]);
  await expect(card(page).getByTestId("completion-hint")).toHaveText(["alexwaumann/ghostty-playground", "acme/web"]);
  // The linked one's title comes from its detail, read once while it is listed.
  await expect(rows(page).nth(1)).toContainText("Use refresh tokens");
  await shot(page, "pr-card-repos");
});

// The bubble's chip (#138 in the merged colour, its title and owner/repo#N as the tooltip):
// src/components/thread/UserBubble.test.tsx ("a pull request tag is a chip ...").
test("in a thread: a pull request picked in the thread's editor is sent as owner/repo#N and drawn as a chip in the bubble", async ({ page }) => {
  await mockPost("thread?state=idle"); // s-r1 in code-foundry
  await openApp(page);
  await row(page, "s:s-r1").click();
  await expect(page.getByTestId("thread-pane")).toBeVisible();
  await page.getByTestId("thread-composer").locator('[contenteditable="true"]').click();
  await page.keyboard.type("#138");
  await expect(labels(page)).toHaveText(["#138"]);
  await page.keyboard.press("Enter");
  await page.keyboard.type("broke it?");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await invocations()).find((i) => i.name === "thread.send")?.args.text ?? "").toBe("alexwaumann/code-foundry#138 broke it?");
  const chip = page.getByTestId("thread-user").last().locator('[data-tag-kind="pr"]');
  await expect(chip).toHaveText("#138");
  await expect(page.locator('[data-testid="thread-text"]').last()).toContainText("Got it");
  if (process.env.SHOTS) {
    await expect(async () => {
      await page.mouse.move(0, 0);
      await chip.hover();
      await expect(openTooltip(page)).toBeVisible({ timeout: 1500 });
    }).toPass();
    await shot(page, "pr-bubble");
  }
});
