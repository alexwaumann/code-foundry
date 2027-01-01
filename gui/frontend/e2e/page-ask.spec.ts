import { expect, test, type Page } from "@playwright/test";
import { devPlugin } from "./devPlugin";
import { resetMock, threadsOpenAsTabs } from "./fixtures";
import { nativePages } from "./page-port";
import { openShellApp, paneNode, seedLayout, threadTab } from "./shell";

/**
 * A trusted page's question after a click (ask of @cf/view, dialog.show), in the app's question
 * dialog over the whole window: a destructive button that is not the main one at the left, apart, and
 * the answer back in the page as a DialogResult. SHOTS=<dir> saves the question in both schemes. The
 * answer's shape and its errors: src/pagelib/question.test.ts; the dialog's rules:
 * src/components/confirm/ConfirmDialog.test.tsx.
 */

const PAGE = `<!doctype html><html><head><link rel="stylesheet" href="cf-sdk://v1/ui.css"></head><body><div id="root"></div><script type="module">
  import { createElement as h, useState } from "react";
  import { createRoot } from "react-dom/client";
  import { Button } from "@cf/ui";
  import { ask } from "@cf/view";
  function App() {
    const [said, setSaid] = useState("");
    const close = () => {
      void ask({
        title: "Save changes to notes.md?",
        text: "Closing loses what you typed since the last save.",
        buttons: [{ id: "discard", label: "Discard", destructive: true }, { id: "save", label: "Save" }],
        cancelLabel: "Keep editing",
      }).then((r) => { setSaid(r.status + ":" + (r.status === "cancelled" ? r.reason : r.data.button)); }, (e) => { setSaid("error:" + e.code); });
    };
    return h("main", { style: { padding: 16 } }, h(Button, { onClick: close }, "Close notes"), h("output", null, said));
  }
  createRoot(document.getElementById("root")).render(h(App));
</script></body></html>`;

const viewer = (page: Page) => page.frameLocator('[data-testid="native-page"]');
const said = (page: Page) => viewer(page).locator("output");
const question = (page: Page) => page.getByRole("dialog", { name: "Save changes to notes.md?" });

async function asked(page: Page) {
  await nativePages(page);
  await devPlugin("/Users/dev/src/notes", {
    "ui/index.html": PAGE,
    "plugin.json": JSON.stringify({ name: "notes", displayName: "Notes", version: "0.1.0", protocol: 2, surfaces: [{ id: "main", title: "Notes", scope: "thread", entry: "ui/index.html" }] }),
  });
  await seedLayout(paneNode("p-1", [threadTab("s-1"), { id: "t-page", kind: "plugin.notes.main", thread: "s-1", title: "Notes", params: {} }], "t-page"));
  await openShellApp(page);
  await viewer(page).getByRole("button", { name: "Close notes" }).click();
  await expect(question(page)).toBeVisible();
}

test.beforeEach(async () => {
  await resetMock();
  await threadsOpenAsTabs();
});

test("asks after a click: Discard at the left apart, and the page hears the button that was pressed", async ({ page }) => {
  await asked(page);
  await expect(question(page)).toContainText("Closing loses what you typed since the last save.");
  await expect(question(page).getByRole("button")).toHaveText(["Discard", "Keep editing", "Save"]);
  await expect(question(page).locator("[data-slot=dialog-buttons-start]").getByRole("button")).toHaveText(["Discard"]);
  // Guarded: it takes a press once the moment has passed.
  const save = question(page).getByRole("button", { name: "Save" });
  await expect(save).not.toHaveAttribute("aria-disabled", "true");
  await save.click();
  await expect(question(page)).toHaveCount(0);
  await expect(said(page)).toHaveText("resolved:save");
});

test("hears how the question closed without a button", async ({ page }) => {
  await asked(page);
  await page.keyboard.press("Escape");
  await expect(question(page)).toHaveCount(0);
  await expect(said(page)).toHaveText("cancelled:escape");
  await viewer(page).getByRole("button", { name: "Close notes" }).click();
  await question(page).getByRole("button", { name: "Keep editing" }).click();
  await expect(said(page)).toHaveText("cancelled:cancel");
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`page question shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.beforeEach(({ browserName }) => {
      test.skip(!process.env.SHOTS || browserName !== "webkit", "SHOTS=<dir> with WebKit only");
    });

    test("the question", async ({ page }) => {
      await asked(page);
      await expect(question(page).getByRole("button", { name: "Save" })).not.toHaveAttribute("aria-disabled", "true");
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${String(process.env.SHOTS)}/page-question-${scheme}.png` });
    });
  });
}
