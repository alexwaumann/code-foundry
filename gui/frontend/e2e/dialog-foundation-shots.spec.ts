import { expect, test, type Page } from "@playwright/test";
import { devPlugin } from "./devPlugin";
import { resetMock, threadsOpenAsTabs } from "./fixtures";
import { nativePages } from "./page-port";
import { openShellApp, paneNode, seedLayout, threadTab } from "./shell";

/**
 * The dialog foundation (lib/dialogPolicy.ts, lib/dialogFrame.ts): screenshots only, of the app's
 * dialogs and a page's in both places, in a small window, the four notices and a pending button.
 * SHOTS=<dir> saves them in both schemes (WebKit, 2x). Its rules are lib/dialogContract.test.tsx's.
 */

const PAGE = `<!doctype html><html><head><link rel="stylesheet" href="cf-sdk://v1/ui.css"></head><body><div id="root"></div><script type="module">
  import { createElement as h, useState } from "react";
  import { createRoot } from "react-dom/client";
  import { Button, Dialog, DialogBody, DialogButton, DialogButtons, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogNotice, DialogTitle, Input } from "@cf/ui";
  function App() {
    const [open, setOpen] = useState("");
    const shut = (next) => { if (!next) setOpen(""); };
    return h("main", { style: { padding: 16, display: "flex", gap: 8 } },
      h(Button, { onClick: () => { setOpen("edit"); } }, "Edit"),
      h(Button, { onClick: () => { setOpen("notices"); } }, "Notices"),
      h(Button, { onClick: () => { setOpen("publish"); } }, "Publish"),
      h(Dialog, { open: open === "edit", onOpenChange: shut },
        h(DialogContent, null,
          h(DialogHeader, null, h(DialogTitle, null, "Edit v0.30.0")),
          h(DialogBody, null, h(Input, { "aria-label": "Notes", defaultValue: "Fixes the resize race" })),
          h(DialogButtons, null,
            h(DialogClose, { asChild: true }, h(DialogButton, null, "Cancel")),
            h(DialogButton, { main: true }, "Save")))),
      h(Dialog, { open: open === "notices", onOpenChange: shut, position: "center" },
        h(DialogContent, { width: "md" },
          h(DialogHeader, null, h(DialogTitle, null, "Publish v0.30.0?")),
          h(DialogBody, null, h(DialogDescription, null, "Its notes go out with the tag.")),
          h(DialogNotice, { tone: "info" }, "It runs on main."),
          h(DialogNotice, { tone: "success" }, "The checks passed."),
          h(DialogNotice, { tone: "warning" }, "Two notes are unsaved."),
          h(DialogNotice, { tone: "error" }, "Couldn’t reach the registry."),
          h(DialogButtons, null,
            h(DialogClose, { asChild: true }, h(DialogButton, null, "Cancel")),
            h(DialogButton, { main: true }, "Publish")))),
      h(Dialog, { open: open === "publish", onOpenChange: shut },
        h(DialogContent, null,
          h(DialogHeader, null, h(DialogTitle, null, "Publish v0.30.0?")),
          h(DialogBody, null, h(DialogDescription, null, "Its notes go out with the tag.")),
          h(DialogButtons, null,
            h(DialogClose, { asChild: true }, h(DialogButton, null, "Cancel")),
            h(DialogButton, { main: true, pending: true, pendingLabel: "Publishing…" }, "Publish")))));
  }
  createRoot(document.getElementById("root")).render(h(App));
</script></body></html>`;

const viewer = (page: Page) => page.frameLocator('[data-testid="native-page"]');

async function pageOpen(page: Page, drawn = true) {
  await nativePages(page);
  await devPlugin("/Users/dev/src/releases", {
    "ui/index.html": PAGE,
    "plugin.json": JSON.stringify({ name: "releases", displayName: "Releases", version: "0.1.0", protocol: 2, surfaces: [{ id: "main", title: "Releases", scope: "thread", entry: "ui/index.html" }] }),
  });
  await seedLayout(paneNode("p-1", [threadTab("s-1"), { id: "t-page", kind: "plugin.releases.main", thread: "s-1", title: "Releases", params: {} }], "t-page"));
  await openShellApp(page);
  // The page drawn, so that only the dialog differs between two runs.
  if (drawn) await expect(viewer(page).getByRole("button", { name: "Publish" })).toBeVisible();
}

async function pageDialog(page: Page, button: string) {
  await viewer(page).getByRole("button", { name: button }).click();
  await expect(viewer(page).locator('[data-dialog-root] [data-slot="dialog-content"][data-drawn]')).toBeVisible();
  await page.mouse.move(2, 2);
}

/** One of the app's questions, as a command's refusal asks it. */
async function ask(page: Page, req: Record<string, unknown>) {
  await page.evaluate((r) => { void (window as unknown as { __cfModule: (p: string) => Promise<{ requestConfirm: (r: unknown) => Promise<boolean> }> }).__cfModule("/src/stores/confirm.ts").then((m) => m.requestConfirm(r)); }, req);
  const dialog = page.getByTestId("confirm-dialog");
  await expect(dialog).toBeVisible();
  // Done fading in.
  await expect(dialog).toHaveCSS("opacity", "1");
  await page.mouse.move(2, 2);
}

const REMOVE = { title: "Remove worktree feat/resize-race?", message: "Its branch stays. Uncommitted changes in it are lost.", confirmLabel: "Remove worktree" };
const LONG = {
  title: "Replace the draft in code-foundry?",
  message: Array.from({ length: 8 }, () => "What you typed there and did not send is lost, with its pictures and the files it quoted.").join(" "),
  confirmLabel: "Replace the draft and lose what was typed there",
};

test.beforeEach(async () => {
  await resetMock();
  await threadsOpenAsTabs();
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`dialog shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1100, height: 720 } });
    test.beforeEach(({ browserName }) => {
      test.skip(!process.env.SHOTS || browserName !== "webkit", "SHOTS=<dir> with WebKit only");
    });
    const shot = (page: Page, name: string) => page.screenshot({ path: `${String(process.env.SHOTS)}/${name}-${scheme}.png` });

    test("the app's question, upper and centered", async ({ page }) => {
      await pageOpen(page);
      await ask(page, REMOVE);
      await shot(page, "app-upper");
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("confirm-dialog")).toHaveCount(0);
      await ask(page, { ...REMOVE, centered: true });
      await shot(page, "app-center");
    });

    test("the app's question in a small window", async ({ page }) => {
      await page.setViewportSize({ width: 480, height: 360 });
      // The pane is too narrow for the page's buttons here: only the app's question is shot.
      await pageOpen(page, false);
      await ask(page, LONG);
      await shot(page, "app-small");
    });

    test("a page's dialog, its notices and a pending button", async ({ page }) => {
      await pageOpen(page);
      await pageDialog(page, "Edit");
      await shot(page, "page-upper");
      await page.keyboard.press("Escape");
      await pageDialog(page, "Notices");
      await shot(page, "page-notices-center");
      await page.keyboard.press("Escape");
      await pageDialog(page, "Publish");
      await shot(page, "page-pending");
    });
  });
}
