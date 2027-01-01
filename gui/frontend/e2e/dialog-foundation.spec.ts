import { expect, test, type Locator, type Page } from "@playwright/test";
import { devPlugin } from "./devPlugin";
import { mockPost, openApp, resetMock, row, threadsOpenAsTabs } from "./fixtures";
import { nativePages } from "./page-port";
import { openShellApp, paneNode, seedLayout, threadTab } from "./shell";

/**
 * The dialog foundation's geometry, what only a browser lays out (lib/dialogPolicy.ts): the button
 * row lies inside the box with the padding under it that the content has, in the frame (p-5) and in
 * one that goes to its edges with a row padded of its own (p-0); and in a window too short for the
 * dialog, the row stays whole in sight while the rest scrolls. Both hosts. Its rules are
 * src/lib/dialogContract.test.tsx's.
 */

const PAGE = `<!doctype html><html><head><link rel="stylesheet" href="cf-sdk://v1/ui.css"></head><body><div id="root"></div><script type="module">
  import { createElement as h, useState } from "react";
  import { createRoot } from "react-dom/client";
  import { Button, Dialog, DialogBody, DialogButton, DialogButtons, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@cf/ui";
  function Publish() {
    const [pending, setPending] = useState(false);
    return h(DialogButton, { main: true, pending, pendingLabel: "Going…", onClick: () => { setPending(true); } }, "Publish release notes");
  }
  function App() {
    const [open, setOpen] = useState("");
    const shut = (next) => { if (!next) setOpen(""); };
    const long = Array.from({ length: 40 }, (_, i) => h("p", { key: i }, "Line " + (i + 1) + " of the release notes."));
    return h("main", { style: { padding: 16, display: "flex", gap: 8 } },
      h(Button, { onClick: () => { setOpen("frame"); } }, "Framed"),
      h(Button, { onClick: () => { setOpen("edge"); } }, "Edge"),
      h(Button, { onClick: () => { setOpen("long"); } }, "Long"),
      h(Button, { onClick: () => { setOpen("pending"); } }, "Pending"),
      h(Dialog, { open: open === "frame", onOpenChange: shut },
        h(DialogContent, null,
          h(DialogHeader, null, h(DialogTitle, null, "Publish v0.30.0?")),
          h(DialogBody, null, h(DialogDescription, null, "Its notes go out with the tag.")),
          h(DialogButtons, null, h(DialogClose, { asChild: true }, h(DialogButton, null, "Cancel")), h(DialogButton, { main: true }, "Publish")))),
      h(Dialog, { open: open === "edge", onOpenChange: shut },
        h(DialogContent, { className: "overflow-hidden p-0" },
          h(DialogHeader, { className: "px-5 pt-5" }, h(DialogTitle, null, "Pick a release")),
          h("div", { className: "h-40 border-t" }),
          h(DialogButtons, { className: "mt-0 border-t px-5 py-3" }, h(DialogClose, { asChild: true }, h(DialogButton, null, "Cancel"))))),
      h(Dialog, { open: open === "long", onOpenChange: shut },
        h(DialogContent, null,
          h(DialogHeader, null, h(DialogTitle, null, "Release notes")),
          h(DialogBody, null, long),
          h(DialogButtons, null, h(DialogClose, { asChild: true }, h(DialogButton, null, "Cancel")), h(DialogButton, { main: true }, "Publish")))),
      h(Dialog, { open: open === "pending", onOpenChange: shut },
        h(DialogContent, null,
          h(DialogHeader, null, h(DialogTitle, null, "Publish v0.30.0?")),
          h(DialogButtons, null, h(DialogClose, { asChild: true }, h(DialogButton, null, "Cancel")), h(Publish)))));
  }
  createRoot(document.getElementById("root")).render(h(App));
</script></body></html>`;

interface Geometry { boxBottom: number; borderBottom: number; paddingBottom: number; rowBottom: number; rowTop: number; buttonsBottom: number }

/** Where the shown row and its buttons end, against the box's bottom, border and padding. */
function geometry(box: Locator): Promise<Geometry> {
  return box.evaluate((el) => {
    const css = getComputedStyle(el);
    const rows = Array.from(el.querySelectorAll<HTMLElement>('[data-slot="dialog-buttons"]')).filter((r) => !r.closest("[inert]"));
    const row = rows.at(-1);
    if (!row) throw new Error("no button row");
    const r = row.getBoundingClientRect();
    return {
      boxBottom: el.getBoundingClientRect().bottom,
      borderBottom: parseFloat(css.borderBottomWidth),
      paddingBottom: parseFloat(css.paddingBottom),
      rowBottom: r.bottom,
      rowTop: r.top,
      buttonsBottom: Math.max(...Array.from(row.querySelectorAll("button"), (b) => b.getBoundingClientRect().bottom)),
    };
  });
}

/** The row ends where the box's padding begins, and its buttons inside it. */
async function rowInside(box: Locator, what: string) {
  const g = await geometry(box);
  expect(Math.abs(g.boxBottom - g.borderBottom - g.paddingBottom - g.rowBottom), `${what}: ${JSON.stringify(g)}`).toBeLessThanOrEqual(1);
  expect(g.buttonsBottom, what).toBeLessThanOrEqual(g.rowBottom + 0.5);
}

const viewer = (page: Page) => page.frameLocator('[data-testid="native-page"]');

async function pageOpen(page: Page) {
  await nativePages(page);
  await devPlugin("/Users/dev/src/releases", {
    "ui/index.html": PAGE,
    "plugin.json": JSON.stringify({ name: "releases", displayName: "Releases", version: "0.1.0", protocol: 2, surfaces: [{ id: "main", title: "Releases", scope: "thread", entry: "ui/index.html" }] }),
  });
  await seedLayout(paneNode("p-1", [threadTab("s-1"), { id: "t-page", kind: "plugin.releases.main", thread: "s-1", title: "Releases", params: {} }], "t-page"));
  await openShellApp(page);
}

async function pageDialog(page: Page, button: string): Promise<Locator> {
  await viewer(page).getByRole("button", { name: button }).click();
  const box = viewer(page).locator('[data-dialog-root] [data-slot="dialog-content"][data-drawn]');
  await expect(box).toBeVisible();
  return box;
}

test.beforeEach(async () => {
  await resetMock();
  await threadsOpenAsTabs();
});

test("a page's dialog: the row inside the box in the frame and edge to edge, and whole in sight when the rest scrolls", async ({ page }) => {
  await pageOpen(page);
  await rowInside(await pageDialog(page, "Framed"), "framed");
  await page.keyboard.press("Escape");
  await rowInside(await pageDialog(page, "Edge"), "edge to edge");
  await page.keyboard.press("Escape");
  const long = await pageDialog(page, "Long");
  expect(await long.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await rowInside(long, "scrolled");
});

test("the app's dialogs: a question in the frame, Snooze until an event edge to edge, and a long question in a short window", async ({ page }) => {
  await openApp(page);
  const ask = (req: Record<string, unknown>) =>
    page.evaluate((r) => { void (window as unknown as { __cfModule: (p: string) => Promise<{ requestConfirm: (r: unknown) => Promise<boolean> }> }).__cfModule("/src/stores/confirm.ts").then((m) => m.requestConfirm(r)); }, req);
  const question = page.getByTestId("confirm-dialog");
  await ask({ title: "Remove worktree feat/x?", message: "Its branch stays.", confirmLabel: "Remove worktree" });
  await expect(question).toHaveCSS("opacity", "1");
  await rowInside(question, "a question");
  await page.keyboard.press("Escape");
  await expect(question).toHaveCount(0);

  await mockPost("thread-info?scenario=ws9");
  await row(page, "s:s-ti-ws").click({ button: "right" });
  await page.getByTestId("menu-snooze").hover();
  await page.getByTestId("snooze-until-event").hover();
  await page.getByTestId("snooze-more-events").click();
  const picker = page.getByTestId("snooze-event-dialog");
  await expect(picker).toHaveCSS("opacity", "1");
  await rowInside(picker, "Snooze until an event");
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);

  await page.setViewportSize({ width: 480, height: 360 });
  await ask({ title: "Replace the draft?", message: "What you typed there is lost. ".repeat(40), confirmLabel: "Replace draft" });
  await expect(question).toHaveCSS("opacity", "1");
  expect(await question.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await rowInside(question, "a long question in a short window");
});

test("a main button that goes pending keeps its width from the first frame: nothing shrinks and grows back", async ({ page }) => {
  await pageOpen(page);
  const box = await pageDialog(page, "Pending");
  const main = box.locator("[data-dialog-main]");
  // Past the dialog's first moment, in which its main button takes no press.
  await expect(main).not.toHaveAttribute("aria-disabled", "true");
  const widths = await main.evaluate((el) => new Promise<{ before: number; commit: number; frame: number }>((done) => {
    const before = el.getBoundingClientRect().width;
    // Read as React has committed the pending label, and again in the first frame drawn with it.
    new MutationObserver((_, watch) => {
      watch.disconnect();
      const commit = el.getBoundingClientRect().width;
      requestAnimationFrame(() => { done({ before, commit, frame: el.getBoundingClientRect().width }); });
    }).observe(el, { attributes: true, attributeFilter: ["aria-busy"] });
    (el as HTMLButtonElement).click();
  }));
  await expect(main).toHaveText("Going…");
  expect(Math.abs(widths.commit - widths.before), JSON.stringify(widths)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(widths.frame - widths.before), JSON.stringify(widths)).toBeLessThanOrEqual(0.5);
});
