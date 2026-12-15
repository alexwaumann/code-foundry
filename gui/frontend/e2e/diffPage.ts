import { expect, type Locator, type Page } from "@playwright/test";
import { openPluginPage } from "./pluginPage";

/** e2e/pages/diff: a page with nothing but a Diff, which a test gives its props. */
interface DiffPageWindow {
  diffPage: { show: (props: object) => void; h: (...args: unknown[]) => unknown; selected: unknown[]; tops: unknown[]; folds: unknown[] };
  pluginHost: { draft: unknown };
}
/** Of DiffFile and DiffProps (src/pagelib/Diff.tsx) what a test sets. */
type File = Record<string, string | number | boolean | null> & { path: string };
type Shown = Record<string, unknown> & { files?: File[]; patch?: string | null };

export async function openDiffPage(page: Page, size = { width: 900, height: 640 }): Promise<Locator> {
  await page.setViewportSize(size);
  await openPluginPage(page, "gui/frontend/e2e/pages/diff/index.html", "github-dark");
  await page.waitForFunction(() => "diffPage" in window);
  return page.getByRole("region");
}

/** Changes some of the Diff's props. Values only; a null leaves one out. */
export async function show(page: Page, props: Shown): Promise<void> {
  await page.evaluate((next) => {
    (window as unknown as DiffPageWindow).diffPage.show(Object.fromEntries(Object.entries(next).map(([key, value]) => [key, value ?? undefined])));
  }, props);
}

export const told = (page: Page, what: "selected" | "tops" | "folds") => page.evaluate((key) => (window as unknown as DiffPageWindow).diffPage[key], what);
export const lastTold = async (page: Page, what: "selected" | "tops" | "folds") => (await told(page, what)).at(-1);

/** Everything in view has its colours. */
export const ready = (page: Page) => expect(page.locator("[data-cf-loading]")).toHaveCount(0);

/** The part of the diff that is one file's. */
export const fileBox = (page: Page, path: string) => page.locator("diffs-container").filter({ has: page.locator(`[data-diff-file="${path}"]`) });
export const fileRow = (page: Page, path: string) => page.locator(`[data-diff-file="${path}"]`);
/** A file's row of code, by its number on a side. */
export const line = (page: Page, path: string, number: number, side: "base" | "head" = "head") =>
  fileBox(page, path).locator(`[data-content] [data-line="${String(number)}"]${side === "base" ? '[data-line-type="change-deletion"]' : ':not([data-line-type="change-deletion"])'}`);

export const numbered = (n: number, text = (i: number) => `export const step${String(i)} = (input: number) => input + ${String(i)};`) => Array.from({ length: n }, (_, i) => text(i + 1));
export const textOf = (lines: readonly string[]) => `${lines.join("\n")}\n`;

/** A file whose lines at `changed` are others. */
export function changedFile(path: string, lines: readonly string[], changed: readonly number[]): File & { base: string; head: string } {
  return { path, status: "modified", base: textOf(lines), head: textOf(lines.map((text, i) => (changed.includes(i + 1) ? `${text} // now another` : text))) };
}
