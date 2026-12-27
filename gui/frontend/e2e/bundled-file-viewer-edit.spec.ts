import { expect, test, type Page } from "@playwright/test";
import { CF, invocations, invokeAs, mockPost, mockUrl, openApp, placeInPane, resetMock, row, SHOWN_PAGE } from "./fixtures";
import { nativePages } from "./page-port";

/**
 * The bundled file viewer as the File tabs' view, editing, for what only the whole app shows: the
 * editor in the page, what it hands Code Foundry and writes, a thread's request and its answer,
 * the text typed there taken up again after the window reloads, the page crashes and the daemon
 * restarts, and by the app's own viewer one switch away. What the hook hands in and when is
 * src/pagelib/useUnsavedText.test.tsx's.
 */

const FILE = `${CF}/config.toml`;

const viewer = (page: Page) => page.frameLocator(SHOWN_PAGE);
const line = (page: Page, n: number) => viewer(page).locator(`[data-content][contenteditable="true"] [data-line="${String(n)}"]`);
const status = (page: Page) => viewer(page).locator(".edit-status");
const request = (page: Page) => viewer(page).locator(".request");
const dot = (page: Page, name = "config.toml") => page.getByRole("tab", { name }).getByTestId("tab-unsaved");

async function disk(path: string): Promise<string | null> {
  const res = await fetch(`${mockUrl}/__mock/fs/text?path=${encodeURIComponent(path)}`);
  return ((await res.json()) as { text: string | null }).text;
}

/** The text of `path` that Code Foundry holds; null for none. */
async function held(path: string): Promise<string | null> {
  const res = await fetch(`${mockUrl}/__mock/unsaved?path=${encodeURIComponent(path)}`);
  return ((await res.json()) as { text: string | null }).text;
}

async function writeDisk(path: string, text: string): Promise<void> {
  await mockPost(`fs/write?path=${encodeURIComponent(path)}&text=${encodeURIComponent(text)}`);
}

async function fromThread(name: string, args: Record<string, string>): Promise<void> {
  const { ok, message } = await invokeAs("s-r1", name, args);
  expect(ok, message).toBe(true);
}

/** The app with the bundled viewer chosen for File tabs, and thread s-r1's tab in front. */
async function opened(page: Page): Promise<void> {
  await mockPost("thread?state=idle"); // s-r1, in the project
  await writeDisk(FILE, "port = 1\nhost = \"a\"\n");
  await nativePages(page);
  await openApp(page);
  await row(page, "s:s-r1").click();
}

/** Types at the end of line `n`, in the page. */
async function typeAt(page: Page, n: number, text: string): Promise<void> {
  await line(page, n).click();
  await page.keyboard.press("End");
  await page.keyboard.type(text);
}

/** The file open in the viewer with the pencil on and ` = 2` typed on its first line, which Code Foundry holds. */
async function typed(page: Page): Promise<void> {
  await opened(page);
  await fromThread("file.open", { path: FILE });
  await viewer(page).getByRole("button", { name: "Edit", exact: true }).click();
  await typeAt(page, 1, "0");
  await expect(status(page)).toHaveText("Unsaved");
  await expect(dot(page)).toBeVisible();
  // The dot comes with the keystroke; Code Foundry has the text once typing rests.
  await expect.poll(async () => (await invocations()).some((i) => i.name === "file.edit" && i.args.text === "port = 10\nhost = \"a\"\n")).toBe(true);
}

test.beforeEach(async () => { await resetMock(); });

test("the pencil edits in place; cmd+S and Save write the file, and the pencil goes back to reading", async ({ page }) => {
  const pencil = viewer(page).locator('header .icon[aria-pressed="true"]');
  const look = () => pencil.evaluate((b) => { const s = getComputedStyle(b); return [s.opacity, s.color, s.backgroundColor].join(" "); });
  await typed(page);
  // Unsaved text holds the pencil down, and it looks pressed all the same, as the original's does.
  await expect(pencil).toHaveAttribute("aria-disabled", "true");
  const held = await look();
  await page.keyboard.press("Meta+s");
  await expect(status(page)).toHaveText("Editing");
  await expect(dot(page)).toHaveCount(0);
  await expect(pencil).not.toHaveAttribute("aria-disabled", "true");
  expect(held).toBe(await look());
  expect(await disk(FILE)).toBe("port = 10\nhost = \"a\"\n");

  await typeAt(page, 2, " # b");
  await viewer(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(status(page)).toHaveText("Editing");
  expect(await disk(FILE)).toBe("port = 10\nhost = \"a\" # b\n");

  await viewer(page).getByRole("button", { name: "Edit", exact: true }).click();
  await expect(status(page)).toHaveCount(0);
  await expect(viewer(page).locator('[data-content][contenteditable="true"]')).toHaveCount(0);
  await expect(viewer(page).locator('[data-content] [data-line="1"]')).toHaveText("port = 10");
});

test("a thread's request opens the editor under its band, and Save and tell writes, tells and ends it", async ({ page }) => {
  await opened(page);
  await fromThread("file.open", { path: FILE, edit: "true", line: "2", note: "Set the host on line 2" });
  await expect(request(page)).toContainText("asked you to edit this file");
  await expect(request(page).locator("blockquote")).toHaveText("Set the host on line 2");
  await expect(request(page).getByRole("button", { name: "Save and tell thread" })).toBeDisabled();
  await typeAt(page, 2, " # set");
  await request(page).getByRole("button", { name: "Save and tell thread" }).click();
  await expect(request(page)).toHaveCount(0);
  expect(await disk(FILE)).toBe("port = 1\nhost = \"a\" # set\n");
  // The editor stays, with nothing unsaved.
  await expect(status(page)).toHaveText("Editing");
});

test("the request says who else can read the file, Save and tell has the Save chord, and a thread that was not told is said", async ({ page }) => {
  await opened(page);
  await fromThread("file.open", { path: FILE });
  // Another thread asks in the same tab, so that the tab stays s-r1's once the asker is gone.
  const asked = await invokeAs("s-1", "file.open", { path: FILE, edit: "true", note: "Set the port" });
  expect(asked.ok, asked.message).toBe(true);
  await expect(request(page).locator(".fact")).toHaveText("Group and others can read this file (0644).");
  // While a request stands, the chord is on its Save and tell, as it presses that.
  const tell = request(page).getByRole("button", { name: "Save and tell thread" });
  await expect(tell.locator(".chord")).toHaveText("⌘S");
  await expect(viewer(page).locator(".edit-buttons .chord")).toHaveCount(0);
  await mockPost("settings/external?keybindings.file.write=cmd%2Bshift%2Bs");
  await expect(tell.locator(".chord")).toHaveText("⇧⌘S");

  await typeAt(page, 1, "0");
  await mockPost("thread/forget?id=s-1");
  // The page has heard that the thread is gone once the band no longer names it.
  await expect(request(page).locator(".asker")).toHaveText("A thread asked you to edit this file");
  await tell.click();
  await expect(request(page)).toHaveCount(0);
  expect(await disk(FILE)).toBe("port = 10\nhost = \"a\"\n");
  // The thread is gone, and its name with it: the note says why it was not told.
  await expect(viewer(page).locator(".band.error")).toHaveText(/^Saved, but the thread was not told: thread .* \(s-1\) was removed/);
  // Without a request, Save has the chord.
  await expect(viewer(page).locator(".edit-buttons .chord")).toHaveText("⇧⌘S");
  await typeAt(page, 1, "0");
  await expect(viewer(page).locator(".band.error")).toHaveCount(0);
});

test("Dismiss ends a request and leaves the editor; a file to make opens empty and is made", async ({ page }) => {
  await opened(page);
  await fromThread("file.open", { path: FILE, edit: "true", note: "Check it" });
  await request(page).getByRole("button", { name: "Dismiss" }).click();
  await expect(request(page)).toHaveCount(0);
  await expect(status(page)).toHaveText("Editing");

  const made = `${CF}/made.env.example`;
  await fromThread("file.open", { path: made, edit: "true", note: "Write the example" });
  await page.getByRole("tab", { name: "made.env.example" }).click();
  await expect(viewer(page).locator("header strong")).toHaveText("made.env.example");
  await expect(status(page)).toHaveText("New file");
  await typeAt(page, 1, "KEY=");
  await request(page).getByRole("button", { name: "Save and tell thread" }).click();
  await expect(request(page)).toHaveCount(0);
  expect(await disk(made)).toBe("KEY=");
});

test("a file past what other calls carry: what is typed in it is handed in and saved whole", async ({ page }) => {
  // About 800 KiB, with tabs and quotes, which JSON escapes: twice what any other call carries.
  const rows = Array.from({ length: 5000 }, (_, i) => `"row ${String(i)}"\t${"x".repeat(150)}\n`).join("");
  const big = `${CF}/rows.tsv`;
  await mockPost(`fs/write?path=${encodeURIComponent(big)}`, rows);
  await opened(page);
  await fromThread("file.open", { path: big });
  await viewer(page).getByRole("button", { name: "Edit", exact: true }).click();
  await typeAt(page, 1, " # one");
  await expect(status(page)).toHaveText("Unsaved");
  const typed = rows.replace("\n", " # one\n");
  await expect.poll(async () => (await invocations()).some((i) => i.name === "file.edit" && i.args.text === typed)).toBe(true);
  await expect(dot(page, "rows.tsv")).toBeVisible();
  await page.keyboard.press("Meta+s");
  await expect(status(page)).toHaveText("Editing");
  expect(await disk(big)).toBe(typed);
});

test("a file changed on disk under the text: Overwrite writes the text over it", async ({ page }) => {
  await typed(page);
  await writeDisk(FILE, "port = 3\n");
  await page.keyboard.press("Meta+s");
  await expect(viewer(page).locator(".band")).toHaveText(/Changed on disk/);
  expect(await disk(FILE)).toBe("port = 3\n");
  await viewer(page).getByRole("button", { name: "Overwrite" }).click();
  await expect(viewer(page).locator(".band")).toHaveCount(0);
  expect(await disk(FILE)).toBe("port = 10\nhost = \"a\"\n");
});

test("a file that stops being text to edit: the editor goes with nothing typed, and with text typed only Overwrite takes it", async ({ page }) => {
  const pencil = () => viewer(page).getByRole("button", { name: "Edit", exact: true });
  await opened(page);
  await fromThread("file.open", { path: FILE });
  await pencil().click();
  await expect(status(page)).toHaveText("Editing");
  await writeDisk(FILE, "port\0 = 1\n");
  await expect(viewer(page).getByText(/^Binary file/)).toBeVisible();
  await expect(status(page)).toHaveCount(0);
  await expect(pencil()).toHaveCount(0);
  // Text again: the pencil is back, and off.
  await writeDisk(FILE, "port = 1\nhost = \"a\"\n");
  await expect(pencil()).toBeVisible();
  await expect(status(page)).toHaveCount(0);

  await pencil().click();
  await typeAt(page, 1, "0");
  await expect(status(page)).toHaveText("Unsaved");
  await writeDisk(FILE, "port\0 = 1\n");
  await expect(viewer(page).locator(".band")).toHaveText("Changed on disk: now too large or not textOverwrite");
  await expect(viewer(page).getByRole("button", { name: "Reload" })).toHaveCount(0);
  await viewer(page).getByRole("button", { name: "Overwrite" }).click();
  await expect(viewer(page).locator(".band")).toHaveCount(0);
  await expect(status(page)).toHaveText("Editing");
  expect(await disk(FILE)).toBe("port = 10\nhost = \"a\"\n");
  // What Overwrite wrote is text again when it is read anew.
  await page.reload();
  await expect(pencil()).toBeVisible();
  await expect(viewer(page).getByText(/^Binary file/)).toHaveCount(0);
});

test("a narrow pane keeps the pencil, the dot, Unsaved, Discard and Save in view", async ({ page }) => {
  await typed(page);
  // The window at its narrowest (gui/windowframe.go windowMinWidth), the file beside its thread.
  await page.setViewportSize({ width: 940, height: 700 });
  const header = viewer(page).locator("header");
  const parts = [
    header.getByRole("button", { name: "Editing: save or discard to stop" }),
    status(page).locator(".dot"),
    status(page),
    header.getByRole("button", { name: "Discard", exact: true }),
    header.getByRole("button", { name: "Save", exact: true }),
  ];
  // The page takes the new width once the pane's resize reaches it.
  await expect.poll(() => header.evaluate(() => innerWidth)).toBeLessThan(340);
  for (const part of parts) {
    // All of it inside the page, and nothing drawn over its middle.
    const seen = await part.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const at = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
      return { inside: r.left >= 0 && r.right <= innerWidth && r.width > 0, top: !!at && (el === at || el.contains(at)) };
    });
    expect(seen).toEqual({ inside: true, top: true });
  }
});

test("text typed while another tab's is newer keeps the tab's dot, and the tab asks before it closes", async ({ page }) => {
  await typed(page);
  // Another tab or window hands in over the same text.
  await mockPost(`unsaved?path=${encodeURIComponent(FILE)}&text=${encodeURIComponent("theirs\n")}`);
  await typeAt(page, 2, " # mine");
  await expect(viewer(page).locator(".band")).toHaveText(/Another tab has newer unsaved edits/);
  await expect(dot(page)).toBeVisible();
  const close = async () => {
    await line(page, 2).click();
    await page.keyboard.press("Meta+w");
    await expect(page.getByTestId("confirm-dialog")).toContainText("Discard the edits in config.toml?");
  };
  await close();
  await page.getByTestId("confirm-cancel").click();
  await expect(page.getByTestId("confirm-dialog")).toHaveCount(0);
  await expect(dot(page)).toBeVisible();
  await expect(line(page, 2)).toHaveText("host = \"a\" # mine");
  await close();
  await page.getByTestId("confirm-ok").click();
  await expect(page.getByRole("tab", { name: "config.toml" })).toHaveCount(0);
  // Nothing was written, and the other tab's text is still Code Foundry's.
  expect(await disk(FILE)).toBe("port = 1\nhost = \"a\"\n");
});

test("cmd+Z and shift+cmd+Z undo and redo in the editor, and the dot and Unsaved follow", async ({ page }) => {
  await typed(page);
  await page.keyboard.press("Meta+z");
  await expect(line(page, 1)).toHaveText("port = 1");
  await expect(status(page)).toHaveText("Editing");
  await expect(dot(page)).toHaveCount(0);
  await page.keyboard.press("Meta+Shift+z");
  await expect(line(page, 1)).toHaveText("port = 10");
  await expect(status(page)).toHaveText("Unsaved");
  await expect(dot(page)).toBeVisible();
});

// Which presses it takes: src/pagelib/code/pressBelow.test.ts.
test("a click below the last line puts the caret at the end of the text", async ({ page }) => {
  await typed(page);
  await line(page, 2).click();
  await page.keyboard.press("Home");
  // The file ends with a newline, after which the editor has an empty last line.
  const last = await line(page, 3).boundingBox();
  if (!last) throw new Error("the last line is not drawn");
  await page.mouse.click(last.x + 40, last.y + last.height + 60);
  await page.keyboard.type("x");
  await expect(line(page, 3)).toHaveText("x");
  await expect(line(page, 2)).toHaveText("host = \"a\"");
});

// How the page hands its text in when asked, and how long a close waits: src/pagelib/useUnsavedText.test.tsx
// and src/shell/surfaces/panel.test.tsx.
test("a close right after typing has the text handed in first, and asks about it with Save", async ({ page }) => {
  await opened(page);
  await fromThread("file.open", { path: FILE });
  await viewer(page).getByRole("button", { name: "Edit", exact: true }).click();
  // Within the moment the page waits for typing to rest before it hands the text in.
  await typeAt(page, 1, "0");
  await page.keyboard.press("Meta+w");
  await expect(page.getByTestId("confirm-dialog")).toContainText("Save changes to config.toml?");
  await page.getByTestId("confirm-ok").click();
  await expect(page.getByRole("tab", { name: "config.toml" })).toHaveCount(0);
  expect(await disk(FILE)).toBe("port = 10\nhost = \"a\"\n");
});

// The question about text Code Foundry holds, its Save, Discard and Keep editing, and with the
// daemon out of reach: src/stores/fileRequest.test.ts and fileEditGuards.test.ts.
test.describe("text Code Foundry holds asks before its tab closes", () => {
  const close = async (page: Page) => {
    await line(page, 1).click();
    await page.keyboard.press("Meta+w");
    await expect(page.getByTestId("confirm-dialog")).toContainText("Save changes to config.toml?");
  };

  test("Keep editing leaves the text in the page, and after Discard the file opens as it is on disk", async ({ page }) => {
    await typed(page);
    await close(page);
    await page.getByTestId("confirm-cancel").click();
    await expect(page.getByTestId("confirm-dialog")).toHaveCount(0);
    // The page goes on drawing the tab: the app's own editor does not take it.
    await expect(line(page, 1)).toHaveText("port = 10");
    await expect(page.getByTestId("file-tab")).toHaveCount(0);
    await expect(dot(page)).toBeVisible();
    await close(page);
    await page.getByTestId("confirm-alternate").click();
    await expect(page.getByRole("tab", { name: "config.toml" })).toHaveCount(0);
    await expect.poll(async () => (await invocations()).filter((c) => c.name === "file.discard").length).toBe(1);
    expect(await disk(FILE)).toBe("port = 1\nhost = \"a\"\n");
    await fromThread("file.open", { path: FILE });
    await expect(viewer(page).locator('[data-content] [data-line="1"]')).toHaveText("port = 1");
    await expect(status(page)).toHaveCount(0);
    await expect(dot(page)).toHaveCount(0);
  });

  test("Save writes it and closes the tab", async ({ page }) => {
    await typed(page);
    await close(page);
    await page.getByTestId("confirm-ok").click();
    await expect(page.getByRole("tab", { name: "config.toml" })).toHaveCount(0);
    expect(await disk(FILE)).toBe("port = 10\nhost = \"a\"\n");
  });
});

// Which snoozes, closes and moves ask, and which keep the page: src/stores/unheldGuards.test.ts.
test("such text asks before a snooze puts its tab away, and Keep editing keeps it in the page", async ({ page }) => {
  await typed(page);
  await mockPost(`unsaved?path=${encodeURIComponent(FILE)}&text=${encodeURIComponent("theirs\n")}`);
  await typeAt(page, 2, " # mine");
  await expect(viewer(page).locator(".band")).toHaveText(/Another tab has newer unsaved edits/);
  // A snooze from the thread's row, while its File tab is in front.
  const snooze = async () => {
    const r = row(page, "s:s-r1");
    await r.hover();
    await r.getByTestId("row-snooze").click();
    await page.getByTestId("row-snooze-menu").getByTestId("snooze-preset").first().click();
    await expect(page.getByTestId("confirm-dialog")).toContainText("Discard the edits in config.toml?");
  };
  const snoozes = async () => (await invocations()).filter((c) => c.name === "thread.snooze").length;
  await snooze();
  await page.getByTestId("confirm-cancel").click();
  await expect(line(page, 2)).toHaveText("host = \"a\" # mine");
  expect(await snoozes()).toBe(0);
  await snooze();
  await page.getByTestId("confirm-ok").click();
  await expect(page.getByRole("tab", { name: "config.toml" })).toHaveCount(0);
  await expect.poll(snoozes).toBe(1);
});

// Which opens ask, and under which mode: src/stores/unheldGuards.test.ts.
test("such text asks before another thread opens in its thread's place, and Keep editing keeps it", async ({ page }) => {
  // A reset is a new home, which opens threads as Panes: a click replaces the thread shown.
  await typed(page);
  await mockPost(`unsaved?path=${encodeURIComponent(FILE)}&text=${encodeURIComponent("theirs\n")}`);
  await typeAt(page, 2, " # mine");
  await expect(viewer(page).locator(".band")).toHaveText(/Another tab has newer unsaved edits/);
  const click = async () => {
    await row(page, "s:s-1").click();
    await expect(page.getByTestId("confirm-dialog")).toContainText("Discard the edits in config.toml?");
  };
  const opens = async () => (await invocations()).filter((c) => c.name === "thread.open" && c.args.thread === "s-1").length;
  await click();
  await page.getByTestId("confirm-cancel").click();
  await expect(line(page, 2)).toHaveText("host = \"a\" # mine");
  expect(await opens()).toBe(0);
  await click();
  await page.getByTestId("confirm-ok").click();
  await expect(page.getByRole("tab", { name: "config.toml" })).toHaveCount(0);
  await expect.poll(opens).toBe(1);
});

/** Picks `name` in config.toml's tab menu. */
async function switchTo(page: Page, name: string): Promise<void> {
  await page.getByRole("tab", { name: "config.toml" }).click({ button: "right" });
  await page.getByTestId("shell-tab-menu").getByRole("menuitem", { name }).click();
}

const whole = { above: 0, below: 0 };

// While the user tries the built-in, the app's own viewer is one switch away (FileView.test.tsx has
// the switch). The page stays behind it, so what the browser shows is that the viewer has the
// whole tab all the same, with or without an edit, and the page again after the switch back.
test("the original that the tab menu switches to has the whole tab, and the built-in after the switch back", async ({ page }) => {
  await opened(page);
  await fromThread("file.open", { path: FILE });
  await expect(viewer(page).locator('[data-content] [data-line="1"]')).toHaveText("port = 1");
  await switchTo(page, "Switch to Original");
  const file = page.getByTestId("file-tab");
  await expect(file.locator('[data-content] [data-line="1"]')).toHaveText("port = 1");
  await expect.poll(() => placeInPane(file)).toEqual(whole);
  await switchTo(page, "Switch to Built-in");
  await expect(file).toHaveCount(0);
  await expect(viewer(page).locator('[data-content] [data-line="1"]')).toHaveText("port = 1");
  await expect.poll(() => placeInPane(page.getByTestId("plugin-surface"))).toEqual(whole);
});

// What the whole app shows is that the text typed in either goes along.
test("the tab menu switches to the original and back, and the text typed in either goes along", async ({ page }) => {
  await typed(page);
  await switchTo(page, "Switch to Original");
  const file = page.getByTestId("file-tab");
  const own = (n: number) => file.locator(`[data-content][contenteditable="true"] [data-line="${String(n)}"]`);
  await expect(file.getByTestId("file-edit-status")).toHaveText("Unsaved");
  await expect(own(1)).toHaveText("port = 10");
  await expect.poll(() => placeInPane(file)).toEqual(whole);
  await own(2).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" # own");

  await switchTo(page, "Switch to Built-in");
  await expect(file).toHaveCount(0);
  await expect(status(page)).toHaveText("Unsaved");
  await expect(line(page, 2)).toHaveText("host = \"a\" # own");
  await line(page, 1).click();
  await page.keyboard.press("Meta+s");
  await expect(status(page)).toHaveText("Editing");
  expect(await disk(FILE)).toBe("port = 10\nhost = \"a\" # own\n");
});

test.describe("the text typed in the page is taken up again", () => {
  test("after the window reloads", async ({ page }) => {
    await typed(page);
    await page.reload();
    await expect(status(page)).toHaveText("Unsaved");
    await expect(line(page, 1)).toHaveText("port = 10");
    await line(page, 1).click();
    await page.keyboard.press("Meta+s");
    await expect(status(page)).toHaveText("Editing");
    expect(await disk(FILE)).toBe("port = 10\nhost = \"a\"\n");
  });

  test("after the page crashes, by the page again on Retry", async ({ page }) => {
    await typed(page);
    await page.evaluate(() => { (window as unknown as { webkit: { messageHandlers: { pageViews: { crash: () => void } } } }).webkit.messageHandlers.pageViews.crash(); });
    // A built-in that fails says so in its place, and Code Foundry holds the text meanwhile.
    await expect(page.getByTestId("builtin-failed")).toBeVisible();
    await expect(page.getByTestId("file-tab")).toHaveCount(0);
    await expect.poll(() => placeInPane(page.getByTestId("plugin-surface"))).toEqual(whole);
    await expect(dot(page)).toBeVisible();
    await page.getByTestId("builtin-retry").click();
    await expect(status(page)).toHaveText("Unsaved");
    await expect(line(page, 1)).toHaveText("port = 10");
    await line(page, 1).click();
    await page.keyboard.press("Meta+s");
    await expect(status(page)).toHaveText("Editing");
    await expect(dot(page)).toHaveCount(0);
    expect(await disk(FILE)).toBe("port = 10\nhost = \"a\"\n");
  });

  test("after the daemon restarts, which held it in memory only: the page goes on, and Code Foundry has it again", async ({ page }) => {
    await typed(page);
    await marked(page);
    await mockPost("daemon/restart");
    // The plugin's new run has the same files: the document on screen goes on with it.
    await expect.poll(() => held(FILE)).toBe("port = 10\nhost = \"a\"\n");
    expect(await isMarked(page)).toBe(true);
    await expect(status(page)).toHaveText("Unsaved");
    await expect(dot(page)).toBeVisible();
    // Handed in again by the window, without a key: the original shows it from Code Foundry.
    await switchTo(page, "Switch to Original");
    const file = page.getByTestId("file-tab");
    await expect(file.getByTestId("file-edit-status")).toHaveText("Unsaved");
    await expect(file.locator('[data-content][contenteditable="true"] [data-line="1"]')).toHaveText("port = 10");
  });

  test("typed while the daemon is gone, the last keystrokes too, once a new one is up", async ({ page }) => {
    await typed(page);
    await marked(page);
    const back = await cutOff(page);
    await typeAt(page, 2, " # late");
    // The page stays, with what was typed in it, while the window cannot reach the daemon.
    await expect(status(page)).toHaveText("Unsaved");
    await mockPost("daemon/restart");
    await expect(page.getByTestId("builtin-failed")).toHaveCount(0);
    await back();
    await expect.poll(() => held(FILE)).toBe("port = 10\nhost = \"a\" # late\n");
    expect(await isMarked(page)).toBe(true);
    await expect(line(page, 2)).toHaveText("host = \"a\" # late");
    await expect(status(page)).toHaveText("Unsaved");
    await expect(dot(page)).toBeVisible();
    await line(page, 1).click();
    await page.keyboard.press("Meta+s");
    await expect(status(page)).toHaveText("Editing");
    expect(await disk(FILE)).toBe("port = 10\nhost = \"a\" # late\n");
  });

  test("the file changed on disk while the daemon was gone: the conflict, and nothing written over it", async ({ page }) => {
    await typed(page);
    const back = await cutOff(page);
    await typeAt(page, 2, " # late");
    await expect(status(page)).toHaveText("Unsaved");
    await writeDisk(FILE, "port = 5\n");
    await mockPost("daemon/restart");
    await back();
    await expect(line(page, 2)).toHaveText("host = \"a\" # late");
    // Seen once the page's watches are back, before any save.
    await expect(viewer(page).locator(".band")).toHaveText(/^Changed on disk\s*Reload\s*Overwrite$/);
    await line(page, 1).click();
    await page.keyboard.press("Meta+s");
    await expect(viewer(page).locator(".band")).toHaveText(/^Changed on disk\s*Reload\s*Overwrite$/);
    expect(await disk(FILE)).toBe("port = 5\n");
  });
});

/**
 * The window loses the daemon, as when it stops: every new call to it fails (a stream that is
 * open runs on until the daemon ends it). Returns the way back.
 */
async function cutOff(page: Page): Promise<() => Promise<void>> {
  const rpc = (url: URL) => url.origin === mockUrl && url.pathname.startsWith("/codefoundry.v1.");
  const tried = page.waitForEvent("requestfailed", (r) => r.url().includes("/codefoundry.v1."));
  await page.route(rpc, (route) => route.abort("connectionrefused"));
  return async () => {
    // At least one call failed meanwhile, such as the page's hand-in or the window's poll.
    await tried;
    await page.unroute(rpc);
  };
}

/** Marks the page's document, which a new one does not have. */
async function marked(page: Page): Promise<void> {
  await viewer(page).locator("body").evaluate(() => { (window as { cfTestMark?: boolean }).cfTestMark = true; });
}

async function isMarked(page: Page): Promise<boolean> {
  return viewer(page).locator("body").evaluate(() => (window as { cfTestMark?: boolean }).cfTestMark === true).catch(() => false);
}
