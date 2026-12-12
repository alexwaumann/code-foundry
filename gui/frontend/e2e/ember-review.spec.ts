import { expect, test } from "@playwright/test";
import { CF, mockPost, mockUrl, openApp, resetMock } from "./fixtures";

test("review keeps focus in Ember and stacks the worker’s two images in a narrow window", async ({ page }) => {
  await resetMock();
  await mockPost("ember?enabled=true");
  await openApp(page);
  await page.getByTestId("sidebar-ember").click();
  const chat = page.getByTestId("ember-pane");
  const card = chat.getByRole("region", { name: "Add release notes for 0.20" });
  await chat.getByRole("button", { name: "Go to result for Add release notes for 0.20" }).last().click();
  const base = await card.screenshot();
  const args = { id: "t-1a2b3c4d", outcome: "Published the notes and refreshed the screenshot." };
  await page.evaluate(`__cfModule("/src/stores/commands.ts").then(m => m.runCommandForResult("ember.task.done", ${JSON.stringify(args)}, {quiet:true}))`);
  const review = card.getByRole("button", { name: /Review/ });
  await expect(review).toBeVisible();
  const working = await card.screenshot();
  const fixture = async (file: string, a: Buffer, b: Buffer) => {
    const res = await fetch(`${mockUrl}/__mock/compare/fixture`, {
      method: "POST", body: JSON.stringify({ path: `${CF}/${file}`, base: a.toString("base64"), working: b.toString("base64") }),
    });
    expect(res.ok).toBe(true);
  };
  await fixture("docs/notes.md", Buffer.from("# Draft\n"), Buffer.from("# Release notes\n"));
  await fixture("docs/result.png", base, working);
  await review.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Review" });
  await dialog.getByText("notes.md", { exact: true }).click();
  await expect(dialog.getByTestId("diff-code").getByText("Release notes")).toBeVisible();
  const files = dialog.getByRole("listbox", { name: "Changed files" });
  await files.press("ArrowDown");
  await files.press("Enter");
  const images = dialog.getByRole("img");
  await expect.poll(async () => {
    const [oldHeight, newHeight] = await images.evaluateAll((els) => els.map((el) => (el as HTMLImageElement).naturalHeight));
    return !!oldHeight && !!newHeight && newHeight > oldHeight;
  }).toBe(true);
  const positions = () => images.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top));
  await expect.poll(async () => new Set(await positions()).size).toBe(1);
  await page.setViewportSize({ width: 414, height: 750 });
  await expect.poll(async () => new Set(await positions()).size).toBe(2);
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await dialog.getByRole("radio", { name: "Both" }).press("ArrowRight");
  await expect(dialog.getByRole("radio", { name: "After" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(review).toBeFocused();
});
