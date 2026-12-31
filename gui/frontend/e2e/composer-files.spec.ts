import { expect, test, type Page } from "@playwright/test";
import { composeProject, freshCopyByDefault, invocations, invoked, mockPost, mockUrl, openApp, resetMock } from "./fixtures";

// `@` file completion against the mock's file.match (mock/filesystem.ts): each test sets
// the projects' files with POST /__mock/files; the mock logs "search <project> <query>" per
// request. Its ranking is its own: the daemon's (internal/fuzzy) is tested in Go.

const FILES = ["internal/api/thread.go", "gui/frontend/src/api/threads.ts", "internal/store/thread/fork.go", "README.md"];

async function setFiles(project: string, files: readonly string[]): Promise<void> {
  await mockPost(`files?project=${project}&${files.map((f) => `path=${encodeURIComponent(f)}`).join("&")}`);
}

test.beforeEach(async () => {
  await resetMock();
  await setFiles("repo-cf", FILES);
  // "@thr…" would also list the mock's "Write thread docs" in a Threads group above the
  // files (composer-threads.spec.ts covers that group): archived, it is not offered.
  await mockPost("thread/archive?id=s-5");
});

/** The prompt as the draft stores it (tags as tokens). */
const value = (page: Page) => page.getByTestId("composer-prompt");
const card = (page: Page) => page.getByTestId("completion-card");
const rows = (page: Page) => card(page).getByTestId("completion-item");
const labels = (page: Page) => card(page).getByTestId("completion-label");
const tags = (page: Page) => page.getByTestId("prompt-tag");
/** The tooltip's visible line (Radix also renders a visually hidden copy for screen readers). */
const tip = (page: Page) => page.getByTestId("prompt-tag-tooltip").locator("p").first();

async function newThreads(): Promise<number> {
  return (await invocations()).filter((i) => i.name === "thread.new").length;
}

/** The mock's file.match calls ("search <project> <query>"). */
async function searches(): Promise<string[]> {
  const res = await fetch(`${mockUrl}/__mock/files/calls`);
  return ((await res.json()) as string[]).filter((c) => c.startsWith("search "));
}

const THREAD_GO = "[thread.go](cf-file://repo-cf/internal/api/thread.go)";

type Box = { x: number; y: number; width: number; height: number };

async function boxOf(page: Page, testId: string): Promise<Box> {
  const box = await page.getByTestId(testId).boundingBox();
  if (!box) throw new Error(`no box for ${testId}`);
  return box;
}

/** The composer card and its worktree row (the completion card must move neither). */
async function composerBoxes(page: Page): Promise<{ composer: Box; row: Box }> {
  // The row is empty until the project's place is known, a moment after the composer opens.
  await expect(page.getByTestId("composer-worktree-row").locator("> *").first()).toBeVisible();
  return { composer: await boxOf(page, "composer-card"), row: await boxOf(page, "composer-worktree-row") };
}


/** The list's height in layout px and how many rows it shows whole. */
function listFit(page: Page) {
  return card(page)
    .getByRole("listbox")
    .evaluate((list) => {
      const box = list.getBoundingClientRect();
      const whole = [...list.querySelectorAll('[role="option"]')].filter((o) => {
        const r = o.getBoundingClientRect();
        return r.top >= box.top - 0.5 && r.bottom <= box.bottom + 0.5;
      }).length;
      return { height: list.clientHeight, whole, scrolls: list.scrollHeight > list.clientHeight };
    });
}

/** 20 files f01…f20 (with their directory src/ and the five fixture files on disk under src/, 26 rows for @src): more rows than the card shows. */
const MANY = Array.from({ length: 20 }, (_, i) => `src/f${String(i + 1).padStart(2, "0")}.ts`);

test("type @thr: file rows; Enter inserts the base name and a space without sending; send gets @cf-file://", async ({ page }) => {
  await openApp(page);
  await composeProject(page);
  await page.keyboard.type("@thr");
  await expect(card(page)).toBeVisible();
  // One project: no heading; a directory ends with "/".
  await expect(card(page).getByTestId("completion-group")).toHaveCount(0);
  // The listed files and the fixture files on the checkout's disk, as the daemon's search lists them.
  await expect(rows(page)).toHaveCount(9);
  await expect(labels(page).getByText("thread/", { exact: true })).toHaveCount(1);
  const threadGo = rows(page).filter({ has: page.getByTestId("completion-label").getByText("thread.go", { exact: true }) });
  await expect(threadGo).toContainText("internal/api/thread.go");
  await expect(threadGo.getByTestId("completion-hit")).toHaveText(["thr"]);
  await expect(threadGo.getByTestId("completion-label")).toHaveCSS("font-family", /mono|Menlo|Monaco/i);
  await expect(rows(page).nth(0)).toHaveAttribute("aria-selected", "true");
  await expect(card(page).getByRole("listbox")).toHaveAttribute("aria-label", "Files");
  await expect(card(page).getByTestId("completion-hints")).toHaveText(/↑\s*↓\s*move\s*⏎\s*⇥\s*insert\s*esc\s*dismiss/);
  expect(await searches()).toContain("search repo-cf thr");

  const at = (await labels(page).allTextContents()).indexOf("thread.go");
  for (let i = 0; i < at; i++) await page.keyboard.press("ArrowDown");
  await expect(threadGo).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect(card(page)).toHaveCount(0);
  await expect(value(page)).toHaveAttribute("data-value", `${THREAD_GO} `);
  await expect(tags(page)).toHaveText(["thread.go"]);
  await expect(tags(page).nth(0)).toHaveAttribute("data-tag-kind", "file");
  expect(await newThreads()).toBe(0);

  // One project: the tooltip is the path alone.
  await tags(page).nth(0).hover();
  await expect(tip(page)).toHaveText("internal/api/thread.go");
  await page.mouse.move(0, 0);

  await page.keyboard.type("explain it");
  await page.keyboard.press("Enter");
  await expect.poll(newThreads).toBe(1);
  const prompt = (await invoked("thread.new")).args.prompt;
  expect(prompt).toBe("@cf-file://repo-cf/internal/api/thread.go explain it");
  expect(prompt).toContain("@cf-file://repo-cf/internal/api/thread.go ");
});

test("Escape leaves the text; no matches says so; a click inserts a directory; Tab inserts", async ({ page }) => {
  await openApp(page);
  await composeProject(page);
  await page.keyboard.type("@thr");
  await expect(rows(page)).toHaveCount(9);
  await page.keyboard.press("Escape");
  await expect(card(page)).toHaveCount(0);
  await expect(value(page)).toHaveAttribute("data-value", "@thr");
  await expect(page.getByTestId("composer")).toBeVisible();

  await page.keyboard.type(" @zzz");
  await expect(card(page).getByTestId("completion-empty")).toHaveText("No threads or files match");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("READM");
  await expect(labels(page)).toHaveText(["README.md"]);
  await page.keyboard.press("Tab");
  await expect(value(page)).toHaveAttribute("data-value", "@thr [README.md](cf-file://repo-cf/README.md) ");
  await expect(page.getByTestId("composer-input")).toBeFocused();

  await page.keyboard.type("@thre");
  await rows(page).filter({ has: page.getByTestId("completion-label").getByText("thread/", { exact: true }) }).click();
  await expect(value(page)).toHaveAttribute("data-value", "@thr [README.md](cf-file://repo-cf/README.md) [thread/](cf-file://repo-cf/internal/store/thread/) ");
  await expect(tags(page)).toHaveText(["README.md", "thread/"]);
  await expect(page.getByTestId("composer-input")).toBeFocused();
  await tags(page).nth(1).hover();
  await expect(tip(page)).toHaveText("internal/store/thread/");
  expect(await newThreads()).toBe(0);
});

// The card's arrows (wrapping, no new search: the query is unchanged) and the cached answer for a query asked again:
// unit-tested in src/components/compose/useCompletion.test.tsx and src/stores/files.test.ts.

test("a second project: files grouped by project, the primary first; tooltips name the project; removing the project removes its file tag", async ({ page }) => {
  await setFiles("repo-cf", ["internal/api/thread.go", "README.md"]);
  await setFiles("repo-sk", ["internal/api/thread.go", "sketch.md"]);
  await openApp(page);
  await composeProject(page);
  await page.getByTestId("composer-add-project").click();
  await page.getByTestId("composer-add-project-list").getByRole("option").filter({ hasText: "sketches" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("composer-member")).toHaveCount(2);

  await page.getByTestId("composer-input").click();
  await page.keyboard.type("@thread.go");
  await expect(card(page).getByTestId("completion-group")).toHaveText(["code-foundry", "sketches"]);
  await expect(labels(page)).toHaveText(["thread.go", "thread.go"]);
  expect(await searches()).toEqual(expect.arrayContaining(["search repo-cf thread.go", "search repo-sk thread.go"]));
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  const SK = "[thread.go](cf-file://repo-sk/internal/api/thread.go)";
  await expect(value(page)).toHaveAttribute("data-value", `${SK} `);
  await page.keyboard.type("and @thread.go");
  await expect(rows(page)).toHaveCount(2);
  await page.keyboard.press("Enter");
  await expect(value(page)).toHaveAttribute("data-value", `${SK} and ${THREAD_GO} `);

  // More than one project: the tooltip starts with the project's name.
  await tags(page).nth(0).hover();
  await expect(tip(page)).toHaveText("sketches/internal/api/thread.go");
  await page.mouse.move(0, 0);
  await expect(tip(page)).toHaveCount(0);
  await tags(page).nth(1).hover();
  await expect(tip(page)).toHaveText("code-foundry/internal/api/thread.go");
  await page.mouse.move(0, 0);

  // The primary's group first: unit-tested in src/lib/completion.test.ts (fileItems).
  // Removing the project takes its file tag out of the real editor at once (the toast and its Undo:
  // src/stores/compose.test.ts).
  await page.getByRole("button", { name: "Remove sketches" }).click();
  await expect(page.getByTestId("composer-member")).toHaveCount(0);
  await expect(tags(page)).toHaveText(["thread.go"]);
  await expect(value(page)).toHaveAttribute("data-value", `and ${THREAD_GO}`);
  // One project again: no prefix. The prompt moves up under the pointer as the chip row goes, and
  // down again as code-foundry's collision banner comes (a running thread edits it on main): the
  // pointer leaves first, and the hover goes where the tag is then.
  await page.mouse.move(0, 0);
  await expect(page.getByTestId("composer-collision")).toBeVisible();
  await expect(tip(page)).toHaveCount(0);
  await tags(page).nth(0).hover();
  await expect(tip(page)).toHaveText("internal/api/thread.go");
});

// Enter before the first answer, a slow search (Searching…, hints hidden), Escape before the first answer and a failing search: src/components/compose/useCompletion.test.tsx (keys before and after the answer) and CompletionCard.test.tsx (what the card shows).

// The card hangs under the worktree row, out of flow: it moves neither the composer card
// nor that row, and its height is capped to the window below it.
test("the file card hangs under the worktree row, moves nothing and fits the window", async ({ page }) => {
  await setFiles("repo-cf", MANY);
  // Tall enough for the full card under a composer that also shows the collision banner
  // (s-1 runs in code-foundry's folder): the composer is centred, so the place box and its
  // line over the card take half their height from the room under it.
  await page.setViewportSize({ width: 1280, height: 1140 });
  await openApp(page);
  await composeProject(page);
  const before = await composerBoxes(page);
  await page.keyboard.type("@src");
  await expect(rows(page)).toHaveCount(26);
  const after = await composerBoxes(page);
  expect(after).toEqual(before);
  const pop = await boxOf(page, "completion-card");
  expect(pop.y).toBeGreaterThanOrEqual(after.row.y + after.row.height);
  expect(Math.abs(pop.x - after.composer.x)).toBeLessThan(1);
  expect(Math.abs(pop.width - after.composer.width)).toBeLessThan(1);
  // The visible bottom: the composer's scrolling section (the pane ends 8px above the window).
  const section = await boxOf(page, "composer");
  const bottom = Math.min(page.viewportSize()?.height ?? 0, section.y + section.height);
  // 16px stay free under it (a pixel of rounding).
  expect(pop.y + pop.height).toBeLessThanOrEqual(bottom - 16 + 1);
  const fit = await listFit(page);
  expect(fit.scrolls).toBe(true);
  // This window has room for the full card: ~8 rows (15.5rem). A shorter window caps it to
  // whole rows: the next test.
  expect(fit.height).toBe(248);
  expect(fit.whole).toBeGreaterThanOrEqual(1);

  // Arrowing to the last row scrolls the list only: the composer stays put.
  await page.keyboard.press("ArrowUp");
  await expect(rows(page).nth(25)).toHaveAttribute("aria-selected", "true");
  expect(await composerBoxes(page)).toEqual(before);
  const last = await rows(page).nth(25).boundingBox();
  const list = await card(page).getByRole("listbox").boundingBox();
  expect(last && list && last.y + last.height <= list.y + list.height + 0.5).toBe(true);

  await page.keyboard.press("Escape");
  await expect(card(page)).toHaveCount(0);
  expect(await composerBoxes(page)).toEqual(before);
});

test("a short window shows fewer rows; a taller one all eight; a very short one drops the hints", async ({ page }) => {
  await setFiles("repo-cf", MANY);
  // Short, yet with room for three rows and the hints under the composer.
  await page.setViewportSize({ width: 1280, height: 700 });
  // A fresh copy: no collision banner (s-1 runs in code-foundry's folder) taking the short window's room.
  await freshCopyByDefault();
  await openApp(page);
  await composeProject(page);
  const before = await composerBoxes(page);
  await page.keyboard.type("@src");
  await expect(rows(page)).toHaveCount(26);
  expect(await composerBoxes(page)).toEqual(before);
  const pop = await boxOf(page, "completion-card");
  expect(pop.y + pop.height).toBeLessThanOrEqual(700 - 16 + 1);
  const short = await listFit(page);
  expect(short.height).toBeLessThan(248);
  expect((short.height - 8) % 28).toBe(0);
  expect(short.whole).toBeGreaterThanOrEqual(1);
  expect(short.whole).toBeLessThan(8);
  // Two rows still fit with the hints.
  await expect(card(page).getByTestId("completion-hints")).toBeVisible();

  // Resizing the window refits the open card.
  await page.setViewportSize({ width: 1280, height: 1060 });
  await expect.poll(async () => (await listFit(page)).height).toBe(248);
  await expect(card(page).getByTestId("completion-hints")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 520 });
  await expect.poll(async () => (await listFit(page)).height).toBeLessThanOrEqual(short.height);
  const tiny = await boxOf(page, "completion-card");
  // Under two rows' room the hints give their space to the rows.
  await expect(card(page).getByTestId("completion-hints")).toBeHidden();
  expect(tiny.y + tiny.height).toBeLessThanOrEqual(520 - 16 + 1);
});
