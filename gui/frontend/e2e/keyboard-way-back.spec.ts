import { expect, test, type Locator, type Page } from "@playwright/test";
import { devPlugin } from "./devPlugin";
import { commandsListed, mockPost, openApp, resetMock, row } from "./fixtures";
import { nativePages } from "./page-port";
import { pageIn } from "./prPages";
import { openShellApp, paneNode, rowNode, seedLayout, threadTab } from "./shell";

// Where the keyboard goes when a dialog that a menu or the palette opened closes: back where the user
// was, the menu's trigger or what had the keyboard before the palette (shell/keyboardReturn.ts), with
// a ring only for one who came by keyboard. What a browser alone shows: a real menu closing before
// its pick runs (OverflowMenu), a field taking the keyboard as its dialog mounts, real keys and
// WebKit's :focus-visible. The rules are unit tests: src/shell/keyboardReturn.test.ts,
// src/components/ui/dialog.test.tsx and menuCloseFocus.test.tsx.

type By = "mouse" | "keyboard";

const ring = (el: Locator) => el.evaluate((e) => e.matches(":focus-visible"));

interface Entry {
  name: string;
  /** Opens the dialog by mouse or by keyboard, and says where the keyboard goes back to. */
  open: (page: Page, by: By) => Promise<{ dialog: Locator; back: Locator }>;
}

const plugin = (page: Page) => page.getByTestId("plugin-row-settings").and(page.locator('[data-plugin="hello"]'));

const entries: Entry[] = [
  {
    // OverflowMenu: the menu keeps its close, and its pick opens the dialog once it has gone.
    name: "Settings → Plugins, a row's ⋯ › Logs",
    open: async (page, by) => {
      await page.keyboard.press("Meta+Comma");
      await page.getByTestId("settings-nav-plugins").click();
      const trigger = plugin(page).getByTestId("plugin-row-menu");
      if (by === "mouse") {
        await trigger.click();
        await page.getByTestId("plugin-menu-logs").click();
      } else {
        await trigger.focus();
        await page.keyboard.press("Enter");
        await page.getByTestId("plugin-menu-logs").focus();
        await page.keyboard.press("Enter");
      }
      return { dialog: page.getByTestId("plugin-logs"), back: trigger };
    },
  },
  {
    // The event picker's field takes the keyboard as it mounts. The sidebar row's menu opens by a
    // right click alone, so the keyboard comes by the thread header's ⋯, which has the same items.
    name: "a thread's Snooze › Until event › More events…",
    open: async (page, by) => {
      await mockPost("thread-info?scenario=ws9");
      if (by === "mouse") {
        await row(page, "s:s-ti-ws").click({ button: "right" });
        await page.getByTestId("menu-snooze").hover();
        await page.getByTestId("snooze-until-event").hover();
        await page.getByTestId("snooze-more-events").click();
        return { dialog: page.getByTestId("snooze-event-dialog"), back: page.getByTestId("thread-list") };
      }
      await row(page, "s:s-ti-ws").click();
      const trigger = page.getByTestId("thread-header-menu-trigger").first();
      await trigger.focus();
      await page.keyboard.press("Enter");
      await page.getByTestId("menu-snooze").focus();
      await page.keyboard.press("ArrowRight");
      await page.getByTestId("snooze-until-event").focus();
      await page.keyboard.press("ArrowRight");
      await page.getByTestId("snooze-more-events").focus();
      await page.keyboard.press("Enter");
      return { dialog: page.getByTestId("snooze-event-dialog"), back: trigger };
    },
  },
  {
    // The palette's field takes the keyboard as it mounts, and Remove Space opens over it.
    name: "the palette's Remove Space",
    open: async (page, by) => {
      await commandsListed(page);
      await page.keyboard.press("Meta+k");
      await page.getByTestId("palette").locator('[data-command="space.new"]').click();
      await expect(page.getByTestId("palette")).toHaveCount(0);
      const before = page.getByTestId("top-bar-sidebar-toggle");
      await before.focus();
      await page.keyboard.press("Meta+k");
      if (by === "mouse") {
        await page.getByTestId("palette").locator('[data-command="space.remove"]').click();
      } else {
        await page.keyboard.type("Remove Space");
        await expect(page.getByTestId("palette").locator('[data-command="space.remove"]')).toHaveAttribute("data-selected", "true");
        await page.keyboard.press("Enter");
      }
      return { dialog: page.getByTestId("remove-space-dialog"), back: before };
    },
  },
];

test.beforeEach(async () => {
  await resetMock();
});

for (const entry of entries) {
  for (const by of ["mouse", "keyboard"] as const) {
    test(`${entry.name}, by ${by}: Escape gives the keyboard back where it was${by === "keyboard" ? ", with its ring" : ", with no ring"}`, async ({ page }) => {
      await openApp(page);
      const { dialog, back } = await entry.open(page, by);
      await expect(dialog).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(back).toBeFocused();
      expect(await ring(back)).toBe(by === "keyboard");
    });
  }
}

test("a row that its dialog took away gives the keyboard to the sheet it was in, not to nothing", async ({ page }) => {
  await openApp(page);
  await page.keyboard.press("Meta+Comma");
  await page.getByTestId("settings-nav-plugins").click();
  await plugin(page).getByTestId("plugin-row-menu").click();
  await page.getByTestId("plugin-menu-uninstall").click();
  await page.getByTestId("uninstall-confirm").click();
  await expect(page.getByTestId("uninstall-dialog")).toHaveCount(0);
  await expect(plugin(page)).toHaveCount(0);
  await expect(page.getByTestId("settings-sheet")).toBeFocused();
});

// A page's own menu and Dialog (@cf/ui) are the app's parts in the page's document: the same way back.
const PAGE = `<!doctype html><html><head><link rel="stylesheet" href="cf-sdk://v1/ui.css"></head><body><div id="root"></div><script type="module">
  import { createElement as h, useState } from "react";
  import { createRoot } from "react-dom/client";
  import { Button, Dialog, DialogBody, DialogButton, DialogButtons, DialogClose, DialogContent, DialogHeader, DialogTitle, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, Input } from "@cf/ui";
  function App() {
    const [open, setOpen] = useState(false);
    return h("main", { style: { padding: 16 } },
      h(DropdownMenu, null,
        h(DropdownMenuTrigger, { asChild: true }, h(Button, null, "More")),
        h(DropdownMenuContent, null, h(DropdownMenuItem, { onSelect: () => { setOpen(true); } }, "Edit release…"))),
      h(Dialog, { open, onOpenChange: setOpen },
        h(DialogContent, null,
          h(DialogHeader, null, h(DialogTitle, null, "Edit v0.30.0")),
          h(DialogBody, null, h(Input, { "aria-label": "Notes" })),
          h(DialogButtons, null, h(DialogClose, { asChild: true }, h(DialogButton, null, "Cancel"))))));
  }
  createRoot(document.getElementById("root")).render(h(App));
</script></body></html>`;

for (const by of ["mouse", "keyboard"] as const) {
  // The menu fades out after its pick opened the dialog, and Radix then hands the keyboard to its
  // trigger: the page's dialog keeps no trap to take it back (shell/menuReturn.ts). The keyboard
  // starts in the other pane, so the first press in the page is also the one that moves the pane's
  // focus there: the page has the keyboard from that press, and the app gives it nothing more
  // that would close the menu (gui/pagepress_darwin_test.go, in the window). The page has a pane of
  // its own, as Panes mode keeps it; stacked with its thread, the first op would move it to a new
  // pane and load it again.
  test(`a page's dialog opened from its own menu, by ${by}: keeps the keyboard as the menu goes, and Escape gives it back to the menu's trigger`, async ({ page }) => {
    await nativePages(page);
    await devPlugin("/Users/dev/src/releases", {
      "ui/index.html": PAGE,
      "plugin.json": JSON.stringify({ name: "releases", displayName: "Releases", version: "0.1.0", protocol: 2, surfaces: [{ id: "main", title: "Releases", scope: "thread", entry: "ui/index.html" }] }),
    });
    await seedLayout(rowNode([paneNode("p-1", [{ id: "t-page", kind: "plugin.releases.main", thread: "s-1", title: "Releases", params: {} }]), paneNode("p-2", [threadTab("s-2")])]), "p-2");
    await openShellApp(page);
    // The page's frame once it is drawn in its pane: before its first layout the app blocks it and
    // hands any focus in it back to the shell, so a focus there would not stay.
    const viewer = await pageIn(page, "p-1");
    const trigger = viewer.getByRole("button", { name: "More" });
    if (by === "mouse") {
      await trigger.click();
      await viewer.getByRole("menuitem", { name: "Edit release…" }).click();
    } else {
      await trigger.focus();
      await page.keyboard.press("Enter");
      await expect(viewer.getByRole("menuitem", { name: "Edit release…" })).toBeFocused();
      await page.keyboard.press("Enter");
    }
    const dialog = viewer.locator('[data-dialog-root] [data-slot="dialog-content"][data-drawn]');
    await expect(dialog).toBeVisible();
    await expect(viewer.getByRole("menu")).toHaveCount(0);
    await page.keyboard.type("Fixes");
    await expect(viewer.getByRole("textbox", { name: "Notes" })).toHaveValue("Fixes");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect(await ring(trigger)).toBe(by === "keyboard");
  });
}
