import { expect, test, type Page } from "@playwright/test";
import { bundledPlugin, devPlugin } from "./devPlugin";
import { CF, invokeAs, mockPost, openApp, resetMock, row } from "./fixtures";
import { nativePages } from "./page-port";

/**
 * SHOTS=<dir>: the kinds that the bundled file viewer draws itself, in the app's own File tab and
 * in the viewer, side by side, in both schemes. What they do is in bundled-file-viewer-kinds.spec.ts.
 */
const FILES: Record<string, { text?: string; original: string; plugin: string }> = {
  "main.ts": { text: 'import { serve } from "./server";\n\n/** Starts on the port the settings name. */\nexport function main(port = 8080): void {\n  serve({ port, log: true });\n}\n', original: "[data-testid=file-code]", plugin: ".code" },
  "notes.md": { text: "# Notes\n\nThe server starts in `main.ts`.\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n", original: "[data-testid=file-markdown]", plugin: "article.document" },
  "data.json": { text: '{"name":"fruit","count":3,"tags":["a","b"],"ok":true,"owner":null}\n', original: "[data-testid=file-json-tree]", plugin: ".json" },
  "logo.svg": { original: "[data-testid=file-image]", plugin: "img" },
  "spec.pdf": { original: "[data-testid=file-pdf] canvas", plugin: "canvas.sheet" },
  "fruit.csv": {
    text: "name,colour,qty,price\npear,green,10,0.80\nfig,purple,9,1.20\nkiwi,brown,,0.45\nplum,purple,\"1,200\",0.30\napple,red,64,0.55\n",
    original: "[data-testid=file-table]", plugin: ".grid-table",
  },
  "events.jsonl": {
    text: ['{"id":2,"type":"push","user":{"name":"ann"},"ok":true}', '{"id":1,"type":"pull","user":{"name":"bo"},"ok":false}', "not json", '{"id":3,"type":"push","tags":["a","b"]}', ""].join("\n"),
    original: "[data-testid=file-records]", plugin: ".grid-table",
  },
  "change.patch": {
    text: [
      "diff --git a/src/a.ts b/src/a.ts", "--- a/src/a.ts", "+++ b/src/a.ts", "@@ -1,3 +1,3 @@", " import { b } from \"./b\";", "-export const a = 1;", "+export const a = 2;", " export const c = b;",
      "diff --git a/src/b.ts b/src/b.ts", "new file mode 100644", "--- /dev/null", "+++ b/src/b.ts", "@@ -0,0 +1,2 @@", "+export const b = 1;", "+export const d = 2;", "",
    ].join("\n"),
    original: "diffs-container", plugin: "diffs-container",
  },
  "server.log": {
    text: [
      "2026-01-02T10:00:00.123Z INFO server started port=8080 env=dev",
      "2026-01-02T10:00:01.020Z DEBUG config loaded path=/etc/app.toml",
      "2026-01-02T10:00:01.554Z [warn] slow request path=/api/items ms=912",
      "    at handler (src/items.ts:31)",
      '{"time":"2026-01-02T10:00:02.001Z","level":"error","msg":"request failed","status":500,"path":"/api/save"}',
      "time=2026-01-02T10:00:03Z level=info msg=\"retry ok\" attempt=2",
      "",
    ].join("\n"),
    original: "[data-testid=file-log]", plugin: ".log",
  },
  "build.txt": {
    text: "\u001b[1m> build\u001b[0m\n\u001b[32m✓\u001b[0m compiled 42 modules\n\u001b[33mwarning\u001b[0m unused import in src/a.ts\n\u001b[31merror\u001b[0m type mismatch in src/b.ts\n",
    original: "[data-testid=file-log]", plugin: ".log",
  },
};
const viewer = (page: Page) => page.frameLocator('[data-testid="native-page"]:not([style*="width: 0px"])');


test.beforeEach(async () => {
  await resetMock();
  for (const [name, { text }] of Object.entries(FILES)) if (text !== undefined) await mockPost(`fs/write?path=${encodeURIComponent(`${CF}/docs/${name}`)}`, text);
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`file kinds shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.skip(!process.env.SHOTS, "SHOTS=<dir>");
    const shot = (page: Page, name: string) => page.screenshot({ path: `${String(process.env.SHOTS)}/${name}-${scheme}.png` });

    test("the original", async ({ page }) => {
      await mockPost("thread?state=idle"); // s-r1, in the project
      await openApp(page);
      await row(page, "s:s-r1").click();
      for (const [name, { original }] of Object.entries(FILES)) {
        expect(await invokeAs("s-r1", "file.open", { path: `${CF}/docs/${name}` })).toMatchObject({ ok: true });
        const tab = page.getByTestId("file-tab");
        await expect(tab).toHaveAttribute("data-path", `${CF}/docs/${name}`);
        await expect(tab.locator(original).first()).toBeVisible();
        await shot(page, `original-${name}`);
      }
    });

    test("the bundled file viewer", async ({ page }) => {
      const files = bundledPlugin("file-viewer");
      await mockPost("thread?state=idle");
      await devPlugin("/Users/dev/src/file-viewer", files);
      await mockPost("settings/external?plugins.file_view=plugin.file-viewer.file");
      await nativePages(page);
      await openApp(page);
      await row(page, "s:s-r1").click();
      for (const [name, { plugin }] of Object.entries(FILES)) {
        expect(await invokeAs("s-r1", "file.open", { path: `${CF}/docs/${name}` })).toMatchObject({ ok: true });
        await expect(viewer(page).locator("header strong")).toHaveText(name);
        await expect(viewer(page).locator(plugin).first()).toBeVisible();
        await expect(viewer(page).locator("[data-cf-loading]")).toHaveCount(0); // code that is drawn, with its colours
        await shot(page, `plugin-${name}`);
      }
    });
  });
}
