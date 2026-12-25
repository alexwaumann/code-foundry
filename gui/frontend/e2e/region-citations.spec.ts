import { expect, test } from "@playwright/test";
import { dragSelect, infoCardOff, invocations, invokeAs, mockPost, openApp, resetMock, row } from "./fixtures";

test.beforeEach(async ({ page }) => {
  await resetMock();
  await infoCardOff();
  await mockPost("thread?state=idle");
  await openApp(page);
  await row(page, "s:s-r1").click();
});

for (const theme of ["dark", "light"] as const) {
  test(`mixed references, PNG crops and source navigation in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    const html =
      '<div data-tabs><section data-tab="Summary">Release health</section><section data-tab="Details"><details><summary>Error rates by release</summary><svg viewBox="0 0 600 90" aria-label="Error rate"><rect x="0" y="0" width="600" height="90" fill="#142433"/><path d="M0 70L72 58 130 68 165 57 227 63 280 36 310 9 345 38 390 65 420 54 460 68 515 61 600 71" stroke="#30daaf" fill="none" stroke-width="3"/></svg><p>Errors returned to baseline within 15 minutes.</p></details></section></div>';
    expect((await invokeAs("s-r1", "thread.visual.add", { html, title: "Release health" })).ok).toBe(true);
    const v = page.locator("[data-reply-visual]");
    await v.getByText("Details").click();
    await v.locator("summary").click();
    const svg = v.locator("svg");
    const editor = page.getByTestId("composer-prompt");
    const chips = editor.locator('[data-tag-kind="cite"]');
    await editor.click();
    await page.keyboard.type("Compare ");
    await svg.click({ modifiers: ["Alt"] });
    await expect(chips).toHaveCount(1);
    await expect(editor.locator('[data-cite-preview="chip"]')).toBeVisible();
    await page.keyboard.type("with ");
    const b = await svg.boundingBox();
    if (!b) throw new Error("chart missing");
    await page.keyboard.down("Alt");
    await page.mouse.move(b.x + b.width * 0.4, b.y + b.height * 0.05);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width * 0.63, b.y + b.height * 0.85, { steps: 6 });
    await page.mouse.up();
    await page.keyboard.up("Alt");
    await expect(editor.locator('[data-cite-preview="chip"]')).toHaveCount(2);
    const metrics = await editor.locator("img").evaluateAll((imgs) =>
      imgs.map((el) => {
        const img = el as HTMLImageElement;
        const c = document.createElement("canvas");
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const ctx = c.getContext("2d");
        if (!ctx) throw new Error("No canvas");
        ctx.drawImage(img, 0, 0);
        const px = ctx.getImageData(0, 0, c.width, c.height).data;
        let green = 0;
        for (let i = 0; i < px.length; i += 4) if ((px[i + 1] ?? 0) > 170 && (px[i] ?? 255) < 90) green++;
        return { width: img.naturalWidth, green, height: img.closest("[data-cite]")?.getBoundingClientRect().height };
      }),
    );
    expect(metrics[0]?.green).toBeGreaterThan(20);
    expect(metrics[1]?.green).toBeGreaterThan(20);
    expect(metrics[1]?.width).toBeLessThan((metrics[0]?.width ?? 0) / 3);
    expect(metrics[1]?.height).toBeLessThanOrEqual(19);
    await page.keyboard.type("and check ");
    await dragSelect(page, v.locator("p"), "within 15 minutes");
    await page.getByTestId("cite-button").click();
    await expect(chips).toHaveCount(3);
    await expect(page.getByTestId("cite-popover")).toHaveCount(0);
    await page.keyboard.type("against last week.");
    await chips.nth(1).hover();
    await expect(page.locator("[data-cite-hover]")).toBeVisible();
    await expect(page.locator('[data-cite-preview="large"]').first()).toBeVisible();
    if (process.env.SHOTS) await page.screenshot({ path: `/tmp/region-hover-${theme}.png`, animations: "disabled" });
    await page.getByTestId("citation-list").click();
    await expect(page.getByTestId("citation-entry")).toHaveCount(3);
    await expect(page.locator("[data-cite-hover]")).toHaveCount(0);
    const toolbar = await page.getByTestId("citation-list").boundingBox();
    await expect.poll(async () => (await page.getByTestId("citation-entry").first().boundingBox())?.x).toBeGreaterThanOrEqual(toolbar?.x ?? 0);
    const last = await page.getByTestId("citation-entry").last().boundingBox();
    expect((last?.y ?? 0) + (last?.height ?? 0)).toBeLessThan((await editor.boundingBox())?.y ?? 0);
    await page.getByLabel("Note for reference 1").fill("Use the full release window");
    if (process.env.SHOTS) await page.screenshot({ path: `/tmp/region-review-${theme}.png`, animations: "disabled" });
    await page.keyboard.press("Escape");
    await chips.nth(1).click();
    await page.getByTestId("cite-comment").fill("What caused this spike?");
    await page.getByTestId("cite-save").click();
    await v.locator("summary").click();
    await v.getByText("Summary").click();
    // Click the initial word, not a chip in the middle of the line.
    await page.getByRole("textbox", { name: "Prompt" }).click({ position: { x: 20, y: 10 } });
    await page.keyboard.press("Enter");
    const bubble = page.getByTestId("thread-user").last();
    await expect(bubble.locator('[data-tag-kind="cite"]')).toHaveCount(3);
    const sent = (await invocations()).find((i) => i.name === "thread.send")?.args;
    expect(sent?.text).toContain("Compare [1] with [2] and check [3] against last week.");
    expect(sent?.text).toContain("Use the full release window");
    expect(sent?.text).toContain("What caused this spike?");
    expect(sent?.attachments?.split("\n")).toHaveLength(2);
    await bubble.locator('[data-tag-kind="cite"]').nth(1).click();
    await page.getByTestId("cite-go-to-source").click();
    await expect(svg).toBeVisible();
    await expect(page.locator("[data-cite-region]")).toBeVisible();
  });
}

test("Cite an area picks a Page card without opening it, supports Escape and removes the reference", async ({ page }) => {
  const path = "/Users/dev/src/code-foundry/docs/hello.html";
  expect((await invokeAs("s-r1", "artifact.attach", { path, title: "Release checklist", icon: "checklist" })).ok).toBe(true);
  const card = page.getByTestId("thread-html-row");
  const chip = page.getByTestId("composer-prompt").locator("[data-cite]");
  const tool = page.getByTestId("cite-area");
  await tool.click();
  await expect(tool).toHaveAttribute("aria-pressed", "true");
  await card.hover();
  await page.mouse.down();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(chip).toHaveCount(0);
  await expect(tool).toHaveAttribute("aria-pressed", "false");
  await tool.click();
  await card.click();
  await expect(chip.locator("img")).toBeVisible();
  await expect(page.getByTestId("thread-html-lightbox")).toHaveCount(0);
  await page.getByTestId("citation-list").click();
  await page.getByRole("button", { name: "Remove reference" }).click();
  await expect(chip).toHaveCount(0);
  await expect(page.getByTestId("citation-list")).toHaveCount(0);
  await card.click();
  await expect(page.getByTestId("thread-html-lightbox")).toBeVisible();
});
