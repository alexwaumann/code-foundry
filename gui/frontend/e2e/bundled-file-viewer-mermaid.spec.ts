import { expect, test, type Page } from "@playwright/test";
import { openPluginPage, setPluginTheme, showFile, writeFile } from "./pluginPage";

/**
 * Mermaid in a page: `Mermaid` and the ```mermaid fences of `Markdown` from `@cf/view`, on the
 * bundled file viewer (plugins/bundled/file-viewer). What Mermaid itself draws is the app's
 * (components/mermaid), tested there.
 */
const FLOW = "flowchart LR\n  A[Start] --> B{Ready?}\n  B --> C[Done]";
const BROKEN = "flowchart LR\n  A --> --> B";
const row = (page: Page, line: number) => page.locator(`[data-content] [data-line="${String(line)}"]`);
const diagram = (page: Page) => page.locator(".cf-mermaid > svg");

test.beforeEach(async ({ page }) => {
  await openPluginPage(page, "plugins/bundled/file-viewer/ui/index.html", "github-dark");
  await writeFile(page, "/r/flow.mmd", FLOW);
  await writeFile(page, "/r/broken.mmd", BROKEN);
});

test("a Mermaid file is its diagram, with its type and nodes in the header; Source is its text", async ({ page }) => {
  await showFile(page, { path: "/r/flow.mmd" });
  await expect(diagram(page)).toBeVisible();
  await expect(diagram(page)).toContainText("Start");
  await expect(page.locator(".details")).toContainText("Flowchart · 3 nodes · ");
  await page.getByRole("radio", { name: "Source" }).click();
  await expect(row(page, 1)).toContainText("flowchart LR");
  await page.getByRole("radio", { name: "Diagram" }).click();
  await expect(diagram(page)).toContainText("Done");
});

test("a diagram that cannot be drawn shows the parser's message and a way to its source", async ({ page }) => {
  await showFile(page, { path: "/r/broken.mmd" });
  const failed = page.getByRole("alert");
  await expect(failed).toContainText("This diagram cannot be drawn");
  await expect(failed.locator("pre")).toContainText("Parse error on line 2");
  await failed.getByRole("button", { name: "Show source" }).click();
  await expect(row(page, 2)).toContainText("A --> --> B");
  await expect(page.getByRole("radio", { name: "Source" })).toBeChecked();
});

test("Markdown draws a mermaid fence; one that cannot be drawn stays its code, with the reason under it", async ({ page }) => {
  await writeFile(page, "/r/notes.md", `# Notes\n\n\`\`\`mermaid\n${FLOW}\n\`\`\`\n\nBetween.\n\n\`\`\`mermaid\n${BROKEN}\n\`\`\`\n`);
  await showFile(page, { path: "/r/notes.md" });
  const fences = page.locator(".cf-mermaid-fence");
  await expect(fences).toHaveCount(1);
  await expect(fences.locator("svg")).toContainText("Ready?");
  const note = page.locator("details", { hasText: "Diagram not drawn: Parse error on line 2" });
  await expect(note).toBeVisible();
  await expect(page.locator(".cf-code pre", { hasText: "A --> --> B" })).toBeVisible();
  await note.locator("summary").click();
  await expect(note.locator("pre")).toContainText("Expecting");
});

test("a drawn diagram takes the theme's colours, and is drawn again in the next theme's", async ({ page }) => {
  await showFile(page, { path: "/r/flow.mmd" });
  /** The first node's fill, and the slot it is drawn from, both as the browser computes a colour. */
  const fills = () => page.evaluate(() => {
    const rect = document.querySelector(".cf-mermaid .node rect");
    const probe = document.createElement("i");
    probe.style.color = getComputedStyle(document.documentElement).getPropertyValue("--cf-surface-sunken").trim().slice(0, 7);
    document.body.append(probe);
    const slot = getComputedStyle(probe).color;
    probe.remove();
    return { node: rect ? getComputedStyle(rect).fill : "", slot };
  });
  await expect(diagram(page)).toBeVisible();
  const dark = await fills();
  expect(dark.node).toBe(dark.slot);
  await setPluginTheme(page, "github-light");
  await expect.poll(async () => { const now = await fills(); return now.node === now.slot && now.node !== dark.node; }).toBe(true);
});
