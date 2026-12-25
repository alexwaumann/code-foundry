import { expect, test, type Page } from "@playwright/test";
import { invocations, invokeAs, mockPost, openApp, resetMock, row } from "./fixtures";

// An artifact's tag under "@": an "Artifacts" group after the threads and the files, from
// artifact.list. The group's rule (Ember's own left out, the order, at most three), the token,
// the projection and the bubble's chip: unit-tested in src/lib/tagCandidates.test.ts and
// src/lib/artifactTag.test.ts. What stays: the tag picked in a thread's real editor, sent, drawn
// in the bubble, and the artifact linked to the thread (the mock's artifactTags.ts).

const PAGE = "/Users/dev/src/code-foundry/docs/hello.html";

/** s-r1 "Fix stale PR badge", and an artifact that another thread (s-3) made. */
async function setup(): Promise<string> {
  await resetMock();
  await mockPost("thread?state=idle");
  const made = await invokeAs("s-3", "artifact.attach", { path: PAGE, title: "Usage dashboard" });
  expect(made.ok).toBe(true);
  return (JSON.parse(made.resultJson) as { artifact: { id: string } }).artifact.id;
}

const labels = (page: Page) => page.getByTestId("completion-card").getByTestId("completion-label");
const headings = (page: Page) => page.getByTestId("completion-card").getByTestId("completion-group");

async function typeInThread(page: Page, text: string): Promise<void> {
  await openApp(page);
  await row(page, "s:s-r1").click();
  await expect(page.getByTestId("thread-pane")).toBeVisible();
  await page.getByTestId("thread-composer").locator('[contenteditable="true"]').click();
  await page.keyboard.type(text);
}

test("@usage: the Artifacts group; the tag sent, drawn in the bubble, and linked", async ({ page }) => {
  const id = await setup();
  await typeInThread(page, "@usage");
  await expect(headings(page).last()).toHaveText("Artifacts");
  await expect(labels(page).last()).toHaveText("Usage dashboard");
  await labels(page).last().click();
  const tag = page.getByTestId("prompt-tag");
  await expect(tag).toHaveText("Usage dashboard");
  await expect(tag).toHaveAttribute("data-tag-kind", "artifact");
  await tag.hover();
  await expect(page.getByTestId("prompt-tag-tooltip").locator("p")).toHaveText(["Page", PAGE]);
  await page.mouse.move(0, 0);

  await page.keyboard.type("has a stale total");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await invocations()).find((i) => i.name === "thread.send")?.args["composer-text"] ?? "").toBe(`[Usage dashboard](cf-artifact://${id}) has a stale total`);
  await expect(page.getByTestId("thread-user").last().locator('[data-tag-kind="artifact"]')).toHaveText("Usage dashboard");
  const listed = await invokeAs("s-r1", "artifact.list", { thread: "s-r1" });
  expect(listed.resultJson).toContain(id);

  // The bubble's tag holds the list's watch; an artifact made since is under "@" all the same.
  const made = await invokeAs("s-3", "artifact.attach", { path: "/Users/dev/src/code-foundry/README.md", title: "Release notes" });
  expect(made.ok).toBe(true);
  await page.keyboard.type("@release");
  await expect(labels(page).last()).toHaveText("Release notes");
});

/** SHOTS=<dir>: the `@` card and the sent bubble, in both schemes (WebKit, 1280x800 at 2x). */
for (const scheme of ["dark", "light"] as const) {
  test.describe(`artifact tag shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.beforeEach(({ browserName }) => {
      test.skip(!process.env.SHOTS || browserName !== "webkit", "SHOTS=<dir> with WebKit only");
    });

    test("the @ card and the bubble", async ({ page }) => {
      const id = await setup();
      await typeInThread(page, "@usage");
      await expect(labels(page).first()).toBeVisible();
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${String(process.env.SHOTS)}/artifact-tag-card-${scheme}.png` });
      await page.keyboard.press("Escape");
      for (let i = 0; i < 6; i++) await page.keyboard.press("Backspace");
      // The token as the composer keeps it, typed in as a paste would put it.
      await page.evaluate((text) => {
        const data = new DataTransfer();
        data.setData("text/plain", text);
        document.querySelector('[data-testid="thread-composer"] [contenteditable="true"]')?.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      }, `[Usage dashboard](cf-artifact://${id}) has a stale total`);
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${String(process.env.SHOTS)}/artifact-tag-composer-${scheme}.png` });
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("thread-user").last()).toContainText("has a stale total");
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${String(process.env.SHOTS)}/artifact-tag-bubble-${scheme}.png` });
    });
  });
}
