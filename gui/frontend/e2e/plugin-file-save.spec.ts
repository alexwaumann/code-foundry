import { expect, test, type Page } from "@playwright/test";
import { devPlugin } from "./devPlugin";
import { CF, invokeAs, mockPost, mockUrl, openApp, resetMock, row } from "./fixtures";
import { nativePages } from "./page-port";

/**
 * A plugin's file view that edits its tab's file with `Code`'s `edit`, `useUnsavedText` and
 * `view.onSave`, for what only the whole app shows: the text typed in the page held by the daemon,
 * cmd+S pressed in the page and Save File from the palette writing it. What the host does with a
 * page's Save is src/components/plugin/PluginSurface.test.tsx's and src/stores/fileEdit.test.ts's,
 * what the hook hands in and when src/pagelib/useUnsavedText.test.tsx's.
 */

const DIR = "/Users/dev/src/save-viewer";
const FILE = `${CF}/notes.txt`;
const MANIFEST = JSON.stringify({
  name: "save-viewer",
  displayName: "Save Viewer",
  version: "0.1.0",
  protocol: 2,
  surfaces: [{ id: "file", title: "File", icon: "file", scope: "file", provides: "file", entry: "ui/index.html" }],
});
const PAGE = `<div id="root"></div><p id="state">clean</p><script type="module">
  import { createElement as h, useEffect, useMemo } from "react";
  import { createRoot } from "react-dom/client";
  import { Code, useFile, useUnsavedText, useView, view } from "@cf/view";
  const say = (text) => { document.getElementById("state").textContent = text; };
  function Editor({ path }) {
    const target = useMemo(() => ({ path }), [path]);
    const text = useUnsavedText(target, useFile(target));
    const { save, unsaved } = text;
    useEffect(() => view.onSave?.(() => { void save().then((r) => { say(r.ok ? "saved" : r.code); }); }), [save]);
    useEffect(() => { if (unsaved) say("unsaved"); }, [unsaved]);
    return text.loading ? null : h("div", { style: { height: "300px" } }, h(Code, { text: text.text, name: path, edit: text.edit }));
  }
  function App() {
    const path = useView()?.model?.path;
    return path ? h(Editor, { path, key: path }) : null;
  }
  createRoot(document.getElementById("root")).render(h(App));
</script>`;

/** The document in view. */
const viewer = (page: Page) => page.frameLocator('[data-testid="native-page"]:not([style*="width: 0px"])');
const line = (page: Page, n: number) => viewer(page).locator(`[data-content][contenteditable="true"] [data-line="${String(n)}"]`);
const state = (page: Page) => viewer(page).locator("#state");

async function disk(path: string): Promise<string | null> {
  const res = await fetch(`${mockUrl}/__mock/fs/text?path=${encodeURIComponent(path)}`);
  return ((await res.json()) as { text: string | null }).text;
}

async function writeDisk(path: string, text: string): Promise<void> {
  await mockPost(`fs/write?path=${encodeURIComponent(path)}&text=${encodeURIComponent(text)}`);
}

/** The app with the plugin chosen for File tabs and notes.txt open in thread s-r1's. */
async function opened(page: Page): Promise<void> {
  await mockPost("thread?state=idle"); // s-r1
  await writeDisk(FILE, "one\ntwo\n");
  await devPlugin(DIR, { "ui/index.html": PAGE, "plugin.json": MANIFEST });
  await mockPost("settings/external?plugins.file_view=plugin.save-viewer.file");
  await nativePages(page);
  await openApp(page);
  await row(page, "s:s-r1").click();
  await open(page, FILE, "one");
}

/** Opens `path` from the thread and waits for its first line. */
async function open(page: Page, path: string, first: string): Promise<void> {
  expect((await invokeAs("s-r1", "file.open", { path })).ok).toBe(true);
  await expect(line(page, 1)).toHaveText(first);
}

/** The Edit menu's Undo, as it reaches the editor in a page's web view (plugin-code-edit.spec.ts). */
const undo = (page: Page) => viewer(page).locator("diffs-container").evaluate((box) => {
  box.shadowRoot?.querySelector("[contenteditable]")?.dispatchEvent(new InputEvent("beforeinput", { inputType: "historyUndo", bubbles: true, composed: true, cancelable: true }));
});

/** Types at the end of line `n`, in the page. */
async function typeAt(page: Page, n: number, text: string): Promise<void> {
  await line(page, n).click();
  await page.keyboard.press("End");
  await page.keyboard.type(text);
}

test.beforeEach(async () => { await resetMock(); });

test("cmd+S in the page writes what was typed there", async ({ page }) => {
  await opened(page);
  await typeAt(page, 1, " more");
  await expect(state(page)).toHaveText("unsaved");
  await page.keyboard.press("Meta+s");
  await expect(state(page)).toHaveText("saved");
  expect(await disk(FILE)).toBe("one more\ntwo\n");
});

test("Save File from the palette saves the page in front", async ({ page }) => {
  await opened(page);
  await typeAt(page, 2, " too");
  await expect(state(page)).toHaveText("unsaved");
  await page.keyboard.press("Meta+k");
  const palette = page.locator('[data-region="palette"]');
  await expect(palette).toBeVisible();
  await page.keyboard.type("Save File");
  await palette.locator('[data-command="file.write"]').click();
  await expect(palette).toHaveCount(0);
  await expect(state(page)).toHaveText("saved");
  expect(await disk(FILE)).toBe("one\ntwo too\n");
});

test("a page with what was typed in it stays loaded behind other files, with its undo", async ({ page }) => {
  await opened(page);
  await typeAt(page, 1, " more");
  // Code Foundry holds it: the tab has its dot.
  await expect(page.getByRole("tab", { name: "notes.txt" }).getByTestId("tab-unsaved")).toBeVisible();
  // The next file but one would otherwise take its document, and the editor would start over.
  for (const name of ["b", "c"]) {
    await writeDisk(`${CF}/${name}.txt`, `${name}\n`);
    expect((await invokeAs("s-r1", "file.open", { path: `${CF}/${name}.txt` })).ok).toBe(true);
    await page.getByRole("tab", { name: `${name}.txt` }).click();
    await expect(line(page, 1)).toHaveText(name);
  }
  await page.getByRole("tab", { name: "notes.txt" }).click();
  await expect(line(page, 1)).toHaveText("one more");
  await undo(page);
  await expect(line(page, 1)).toHaveText("one");
});
