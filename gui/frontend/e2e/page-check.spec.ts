import { expect, test, type Page } from "@playwright/test";
import { MOCK_TOKEN } from "../playwright.config";
import { CF, mockPost, mockUrl, resetMock } from "./fixtures";
import { nativePages } from "./page-port";

/**
 * A page check (code-foundry page.check; docs/notes/page-self-check.md) in a real browser
 * against the mock: the shot page renders a page in a card's frame and its report, marked on
 * <html>, has the page's script error with where it was, and the call the app refused. How a
 * report is collected and when a page has settled are unit-tested (src/lib/pageCheck.test.ts),
 * the daemon and the host in Go.
 */

const PAGE = `${CF}/docs/check-broken.html`;

test.beforeEach(async () => {
  await resetMock();
});

async function checked(page: Page, path: string) {
  await page.setViewportSize({ width: 720, height: 900 });
  await page.goto(`/shot.html?daemon=${encodeURIComponent(mockUrl)}&token=${MOCK_TOKEN}&page=${encodeURIComponent(path)}&thread=s-1&settleMs=8000`);
  await expect(page.locator("html")).toHaveAttribute("data-page-check", /.+/, { timeout: 10_000 });
  return JSON.parse((await page.locator("html").getAttribute("data-page-check")) ?? "{}") as {
    loaded: boolean;
    settled: boolean;
    height: number;
    calls: number;
    problems: { kind: string; call: string; code: string; message: string; where: string }[];
  };
}

test("a check reports the page's script error and the refused call", async ({ page }) => {
  await mockPost(`page?path=${encodeURIComponent(PAGE)}&owner=s-1&how=written&artifact=generated-check`);
  const report = await checked(page, PAGE);
  expect(report.loaded).toBe(true);
  expect(report.problems).toContainEqual(expect.objectContaining({ kind: "script", message: expect.stringContaining("totl"), where: expect.stringMatching(/^check-broken\.html:6:\d+$/) }));
  expect(report.problems).toContainEqual(expect.objectContaining({ kind: "bridge", call: "thraed.list", code: "invalid" }));
});

// Its SDK modules, its stylesheet and its calls are there only where a self-contained page runs.
test("a check renders a self-contained page as one: clean when it works, as tall as it is", async ({ page }) => {
  await nativePages(page);
  const path = `${CF}/docs/self-contained.html`;
  const html = `<!-- cf:artifact v1 --><!doctype html><link rel="stylesheet" href="cf-sdk://v1/ui.css"><div id="root"></div>
<script type="module">
  import { createElement as h } from "react";
  import { createRoot } from "react-dom/client";
  import { Button } from "@cf/ui";
  import { useResource } from "@cf/view";
  function App() {
    const threads = useResource("thread.list", {});
    return h("div", { style: { height: 700 } }, h(Button, null, "Refresh"), h("p", { id: "n" }, threads.data ? "has threads" : ""));
  }
  createRoot(document.getElementById("root")).render(h(App));
</script>`;
  await mockPost(`fs/write?path=${encodeURIComponent(path)}&text=${encodeURIComponent(html)}`);
  await mockPost(`page?path=${encodeURIComponent(path)}&owner=s-1&how=written&artifact=generated-self`);
  const report = await checked(page, path);
  expect(report).toMatchObject({ loaded: true, settled: true, problems: [], calls: 1 });
  expect(report.height).toBeGreaterThanOrEqual(700);
  await expect(page.frameLocator('[data-testid="native-page"]').locator("#n")).toHaveText("has threads");
});
