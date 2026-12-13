import { expect, test } from "@playwright/test";
import { infoCardOff, invokeAs, mockPost, openApp, resetMock, row } from "./fixtures";

for (const theme of ["dark", "light"] as const) {
  test(`Page thumbnails and icons keep a consistent card height in ${theme}`, async ({ page }) => {
    await resetMock();
    await infoCardOff();
    await mockPost("thread?state=idle");
    await page.emulateMedia({ colorScheme: theme });
    await openApp(page);
    await row(page, "s:s-r1").click();
    const path = "/Users/dev/src/code-foundry/docs/hello.html";
    const thumbnail = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 216;
      canvas.height = 132;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas unavailable");
      ctx.fillStyle = "#172232";
      ctx.fillRect(0, 0, 216, 132);
      ctx.fillStyle = "#344054";
      for (const y of [34, 66, 98]) ctx.fillRect(14, y, 188, 2);
      ctx.strokeStyle = "#58d2b1";
      ctx.lineWidth = 5;
      ctx.stroke(new Path2D("M14 94 L38 86 58 93 84 57 96 64 117 22 140 77 157 66 180 88 204 85"));
      return canvas.toDataURL().split(",")[1] ?? "";
    });
    for (const fields of [
      { title: "Release checklist", thumbnail: "", icon: "checklist", description: "Owners and rollout milestones" },
      { title: "Release health", icon: "activity", thumbnail, description: "Error rates by version" },
    ]) {
      const result = await invokeAs("s-r1", "view.inline", { path, again: "true", ...fields });
      expect(result.ok, result.message).toBe(true);
    }
    const cards = page.getByTestId("thread-html-row");
    await expect(cards).toHaveCount(2);
    await expect(cards.first().locator(".lucide-list-checks")).toBeVisible();
    await expect(cards.last().locator("img")).toHaveJSProperty("naturalWidth", 216);
    await expect(cards.last()).toBeInViewport();
    expect((await cards.first().boundingBox())?.height).toEqual((await cards.last().boundingBox())?.height);
    await expect(page.getByTestId("thread-html-lightbox")).toHaveCount(0);
    if (process.env.SHOTS) await page.screenshot({ path: `/tmp/page-cards-${theme}.png`, animations: "disabled" });
    await cards.last().focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("thread-html-lightbox")).toBeVisible();
  });
}
