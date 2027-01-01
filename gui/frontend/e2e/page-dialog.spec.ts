import { expect, test, type Page } from "@playwright/test";
import { devPlugin } from "./devPlugin";
import { resetMock, threadsOpenAsTabs } from "./fixtures";
import { nativePages } from "./page-port";
import { openShellApp, paneNode, seedLayout, threadTab } from "./shell";

/**
 * A plugin page's own Dialog (pagelib/dialog.tsx), where only a browser shows it: drawn in the page
 * over its pane, the page over the rest of the app dimmed, and real keys in it. Its rules (⌘Enter,
 * the first moment, steps, refusals) are src/pagelib/dialog.test.tsx's and pageDialogHost.test.ts's;
 * the window over the whole app is pageview_darwin.m's.
 */

const PAGE = `<!doctype html><html><head><link rel="stylesheet" href="cf-sdk://v1/ui.css"></head><body><div id="root"></div><script type="module">
  import { createElement as h, useState } from "react";
  import { createRoot } from "react-dom/client";
  import { Button, Dialog, DialogBody, DialogButton, DialogButtons, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogStep, DialogTitle, Input } from "@cf/ui";
  import { ask as askUser } from "@cf/view";
  function App() {
    const [open, setOpen] = useState(false);
    const [deleting, setDeleting] = useState(false);
    const [notes, setNotes] = useState("");
    const [log, setLog] = useState([]);
    const say = (line) => { setLog((l) => [...l, line]); };
    const close = () => { setOpen(false); setDeleting(false); setNotes(""); };
    // A question of the page's own (ask, dialog.show) while its dialog is on top.
    const ask = () => {
      void askUser({ title: "Keep the draft?", notice: { tone: "info", text: "Only this page has it." }, buttons: [{ id: "keep", label: "Keep" }] })
        .then((r) => { say("asked:" + r.status + ":" + (r.status === "cancelled" ? r.reason : r.data.button)); }, (e) => { say("asked:" + e.code); });
    };
    return h("main", { style: { padding: 16 } },
      h(Button, { onClick: () => { setOpen(true); } }, "Edit release"),
      h("output", null, log.join(";")),
      h(Dialog, { open, onOpenChange: (next, reason) => {
        say("close:" + reason);
        // Unsaved notes keep it open, unless it went.
        if (!next && notes && reason !== "owner-gone") return;
        if (!next) close();
      } },
        h(DialogContent, null,
          h(DialogStep, { shown: !deleting },
            h(DialogHeader, null, h(DialogTitle, null, "Edit v0.30.0")),
            h(DialogBody, null, h(Input, { "aria-label": "Notes", value: notes, onChange: (e) => { setNotes(e.target.value); } }), h(Button, { onClick: ask }, "Ask")),
            h(DialogButtons, { start: h(DialogButton, { onClick: () => { setDeleting(true); } }, "Delete release…") },
              h(DialogClose, { asChild: true }, h(DialogButton, null, "Cancel")),
              h(DialogButton, { main: true, onClick: () => { say("saved:" + notes); close(); } }, "Save"))),
          h(DialogStep, { shown: deleting, onBack: () => { setDeleting(false); } },
            h(DialogHeader, null, h(DialogTitle, null, "Delete v0.30.0?")),
            h(DialogBody, null, h(DialogDescription, null, "Its tag stays. This cannot be undone.")),
            h(DialogButtons, null,
              h(DialogButton, { onClick: () => { setDeleting(false); } }, "Back"),
              h(DialogButton, { main: true, destructive: true, onClick: () => { say("deleted"); close(); } }, "Delete"))))));
  }
  createRoot(document.getElementById("root")).render(h(App));
</script></body></html>`;

const viewer = (page: Page) => page.frameLocator('[data-testid="native-page"]');
const dialog = (page: Page) => viewer(page).locator("[data-dialog-root]");
const said = (page: Page) => viewer(page).locator("output");

async function opened(page: Page) {
  await nativePages(page);
  await devPlugin("/Users/dev/src/releases", {
    "ui/index.html": PAGE,
    "plugin.json": JSON.stringify({ name: "releases", displayName: "Releases", version: "0.1.0", protocol: 2, surfaces: [{ id: "main", title: "Releases", scope: "thread", entry: "ui/index.html" }] }),
  });
  await seedLayout(paneNode("p-1", [threadTab("s-1"), { id: "t-page", kind: "plugin.releases.main", thread: "s-1", title: "Releases", params: {} }], "t-page"));
  await openShellApp(page);
  await viewer(page).getByRole("button", { name: "Edit release" }).click();
  await expect(dialog(page).locator('[data-slot="dialog-content"][data-drawn]')).toBeVisible();
}

test.beforeEach(async () => {
  await resetMock();
  await threadsOpenAsTabs();
});

test("opens over its page with the rest of the app dimmed, its field with the keyboard, and ⌘Enter saves while Enter does not", async ({ page }) => {
  await opened(page);
  await expect(dialog(page).getByRole("heading")).toHaveText("Edit v0.30.0");
  await expect(page.locator('[data-slot="dialog-overlay"][data-plugin-dialog]')).toHaveCSS("background-color", /rgba?\(/);
  // No ×: its row has Cancel.
  await expect(dialog(page).getByRole("button", { name: /close/i })).toHaveCount(0);
  await expect(dialog(page).getByRole("textbox", { name: "Notes" })).toBeFocused();
  await page.keyboard.type("Fixes");
  await page.keyboard.press("Enter");
  await expect(dialog(page).getByRole("textbox", { name: "Notes" })).toHaveValue("Fixes");
  await expect(said(page)).toHaveText("");
  await page.keyboard.press("Meta+Enter");
  await expect(said(page)).toHaveText("saved:Fixes");
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.locator("[data-plugin-dialog]")).toHaveCount(0);
  // The keyboard is back in the page (a click gives a button in WebKit no focus to go back to).
  await expect(page.locator('[data-testid="native-page"]')).toBeFocused();
});

test("keeps unsaved text on Escape, and asks a second question in the same dialog, which Escape goes back from", async ({ page }) => {
  await opened(page);
  await page.keyboard.type("Draft");
  await page.keyboard.press("Escape");
  await expect(said(page)).toHaveText("close:escape");
  await expect(dialog(page).getByRole("heading")).toHaveText("Edit v0.30.0");
  await dialog(page).getByRole("button", { name: "Delete release…" }).click();
  await expect(dialog(page).getByRole("heading")).toHaveText("Delete v0.30.0?");
  await page.keyboard.press("Escape");
  await expect(dialog(page).getByRole("heading")).toHaveText("Edit v0.30.0");
  await expect(dialog(page).getByRole("textbox", { name: "Notes" })).toHaveValue("Draft");
  await expect(said(page)).toHaveText("close:escape");
  // "Delete release…" has its text on the content's edge, as the field has.
  const field = await dialog(page).getByRole("textbox", { name: "Notes" }).evaluate((el) => el.getBoundingClientRect().x);
  const text = await dialog(page).getByRole("button", { name: "Delete release…" }).evaluate((b) => {
    const range = b.ownerDocument.createRange();
    range.selectNodeContents(b);
    return range.getBoundingClientRect().x;
  });
  expect(Math.abs(text - field)).toBeLessThanOrEqual(1);
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  await expect(said(page)).toHaveText("close:escape;close:cancel");
});

// A question that the page asks from its own dialog is that dialog's child, which the dialog waits
// for: it comes over it at once, and the dialog is there again after, as it was.
test("a question from its dialog comes over it at once, and the dialog is there after", async ({ page }) => {
  await opened(page);
  await page.keyboard.type("Draft");
  await dialog(page).getByRole("button", { name: "Ask" }).click();
  const question = page.getByRole("dialog", { name: "Keep the draft?" });
  await expect(question).toBeVisible();
  await expect(question).toContainText("Only this page has it.");
  await page.keyboard.press("Escape");
  await expect(question).toHaveCount(0);
  await expect(said(page)).toHaveText("asked:cancelled:escape");
  await expect(dialog(page).getByRole("textbox", { name: "Notes" })).toHaveValue("Draft");
});

// The page answers every Escape and keeps its dialog open: at the third the app offers the way out, a
// toast over the page's dialog, whose button closes it as the page's owner going would.
test("offers the way out when the page keeps its dialog open against three Escapes, and closes it from the toast", async ({ page }) => {
  await opened(page);
  await page.keyboard.type("Draft");
  for (let i = 0; i < 3; i++) await page.keyboard.press("Escape");
  await expect(said(page)).toHaveText("close:escape;close:escape;close:escape");
  const toast = page.locator("[data-sonner-toast]", { hasText: "Releases keeps its dialog open." });
  await expect(toast).toBeVisible();
  // Its corners are what the window rounds its hole by (PageDialogs.tsx): a length, not a class jsdom
  // cannot resolve.
  expect(await toast.evaluate((el) => getComputedStyle(el).borderTopLeftRadius)).toMatch(/^[1-9][\d.]*px$/);
  await toast.getByRole("button", { name: "Close it" }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(said(page)).toHaveText("close:escape;close:escape;close:escape;close:owner-gone");
  await expect(toast).toHaveCount(0);
});

test("closes on a press beside its pane once the page lets it", async ({ page }) => {
  await opened(page);
  await page.mouse.click(5, 300);
  await expect(said(page)).toHaveText("close:outside");
  await expect(dialog(page)).toHaveCount(0);
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`page question shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.beforeEach(({ browserName }) => {
      test.skip(!process.env.SHOTS || browserName !== "webkit", "SHOTS=<dir> with WebKit only");
    });

    test("a question over the page's own dialog", async ({ page }) => {
      await opened(page);
      await dialog(page).getByRole("button", { name: "Ask" }).click();
      await expect(page.getByRole("dialog", { name: "Keep the draft?" })).toBeVisible();
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${String(process.env.SHOTS)}/page-question-${scheme}.png` });
    });

    test("the way out over a page's dialog that keeps refusing", async ({ page }) => {
      await opened(page);
      await page.keyboard.type("Draft");
      for (let i = 0; i < 3; i++) await page.keyboard.press("Escape");
      await expect(page.locator("[data-sonner-toast]", { hasText: "keeps its dialog open." })).toBeVisible();
      await page.waitForTimeout(600);
      await page.screenshot({ path: `${String(process.env.SHOTS)}/page-dialog-way-out-${scheme}.png` });
    });
  });
}
