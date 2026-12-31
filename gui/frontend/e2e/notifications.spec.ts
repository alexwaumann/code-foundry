import { expect, test, type Page } from "@playwright/test";
import { mockPost, mockUrl, openApp, resetMock, row, threadPrompt, threadsOpenAsTabs } from "./fixtures";

/**
 * The bell, what only a real browser shows: the popover under the bell inside the window and
 * the keyboard's way in and out, an arrival toast over the app whose button runs its action,
 * and a card's thread link moving the window to the thread in its own space, and a GitHub
 * card's Open PR opening the pull request's tab across the layout stream. The list's order,
 * counts, tones and which command each control runs:
 * src/components/notifications/NotificationBell.test.tsx; the toast rules:
 * src/stores/notificationToasts.test.ts.
 */

test.beforeEach(async () => {
  await resetMock();
  // A spec about thread tabs: a reset is a new home, on Panes.
  await threadsOpenAsTabs();
});

async function notifications(): Promise<{ notifications: { id: string; title: string; status: string }[]; calls: string[] }> {
  const res = await fetch(`${mockUrl}/__mock/notifications`);
  return (await res.json()) as { notifications: { id: string; title: string; status: string }[]; calls: string[] };
}

const post = (q: string) => mockPost(`notifications/post?${q}`);
const enc = encodeURIComponent;

/** Runs a registry command from the window, as a button would. */
async function run(page: Page, name: string, args: Record<string, string>): Promise<void> {
  await page.evaluate(`__cfModule("/src/stores/commands.ts").then((m) => m.runCommand(${JSON.stringify(name)}, ${JSON.stringify(args)}))`);
}

test("the list opens under the bell inside the window, holds the keyboard, and Escape gives it back to the bell", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await openApp(page);
  await mockPost("notifications/seed?quiet=1");
  const bell = page.getByTestId("notification-bell");
  await expect(bell).toHaveAttribute("data-count", "5");
  await bell.focus();
  await page.keyboard.press("Enter");
  const pop = page.getByTestId("notification-popover");
  await expect(pop).toBeVisible();
  const [b, p] = await Promise.all([bell.boundingBox(), pop.boundingBox()]);
  if (!b || !p) throw new Error("no boxes");
  // Under the bell, its right edge at the bell's, inside the window.
  expect(p.y).toBeGreaterThanOrEqual(b.y + b.height);
  expect(Math.abs(p.x + p.width - (b.x + b.width))).toBeLessThanOrEqual(2);
  expect(p.x).toBeGreaterThanOrEqual(0);
  expect(p.y + p.height).toBeLessThanOrEqual(600);
  // The list scrolls on its own when it is taller than its room.
  const list = page.getByTestId("notification-list");
  expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  // The list holds the keyboard (not a card's first button, whose tooltip would open).
  expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe("notification-popover");
  await page.keyboard.press("Escape");
  await expect(pop).toBeHidden();
  await expect(bell).toBeFocused();
});

test("an arrival toasts over the app; its button runs the action, and its × dismisses the notification", async ({ page }) => {
  await openApp(page);
  await post(`title=${enc("CF-213 assigned to you")}&body=${enc("Sidebar count is wrong after archive")}&source=acme-data&action=${enc("Start a thread|start|Look into CF-213")}&action=${enc("Open ticket|open|https://example.com/t")}`);
  const toast = page.locator("[data-sonner-toast]").filter({ has: page.locator("[data-title]", { hasText: "CF-213 assigned to you" }) });
  await expect(toast).toBeVisible();
  await expect(page.getByTestId("notification-bell")).toHaveAttribute("data-count", "1");
  await toast.locator("[data-notice-buttons] button", { hasText: "Start a thread" }).click();
  await expect(toast).toBeHidden();
  await expect.poll(async () => (await notifications()).calls.at(-1)).toMatch(/^notification\.act .*"action":"1"/);
  await expect(page.getByTestId("notification-bell")).toHaveAttribute("data-count", "0");

  await post(`title=${enc("Rotate the key")}&action=${enc("Open task|open|https://example.com/k")}`);
  const second = page.locator("[data-sonner-toast]").filter({ has: page.locator("[data-title]", { hasText: "Rotate the key" }) });
  await second.getByTestId("notification-dismiss").click();
  await expect(second).toBeHidden();
  await expect.poll(async () => (await notifications()).notifications.find((n) => n.title === "Rotate the key")?.status).toBe("dismissed");
});

// Opened with the keyboard in a prompt: sonner handed it back there as the menu took it, and again
// as it moved between presets (components/ui/sonner.tsx, NotificationCorner.tsx), closing the menu.
test("a toast's snooze menu opens over the Toaster's layer and keeps the keyboard, where a preset can be pressed", async ({ page }) => {
  await openApp(page);
  await row(page, "s:s-1").click();
  await threadPrompt(page).click();
  await expect(threadPrompt(page)).toBeFocused();
  await post(`title=${enc("Renew the cert")}`);
  const third = page.locator("[data-sonner-toast]").filter({ has: page.locator("[data-title]", { hasText: "Renew the cert" }) });
  await third.getByTestId("notification-snooze").click();
  const presets = page.getByTestId("notification-snooze-preset");
  await expect(page.getByTestId("notification-snooze-menu")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(presets.first()).toBeFocused();
  await presets.nth(1).hover();
  await expect(presets.nth(1)).toBeFocused();
  await presets.first().click();
  await expect(third).toBeHidden();
  await expect.poll(async () => (await notifications()).notifications.find((n) => n.title === "Renew the cert")?.status).toBe("snoozed");
});

test("a card's thread link moves the window to the thread in its own space", async ({ page }) => {
  await openApp(page);
  await run(page, "space.new", { name: "Other", focus: "false" });
  await run(page, "thread.space.move", { thread: "s-4", space: "Other" });
  await post(`title=${enc("Stage integration failed")}&level=error&thread=s-4&source=test-watcher`);
  await expect(page.getByTestId("space-tab").filter({ hasText: "Main" })).toHaveAttribute("data-current", "true");
  await page.getByTestId("notification-bell").click();
  await page.getByTestId("notification-thread").click();
  await expect(page.getByTestId("notification-popover")).toBeHidden();
  await expect(page.getByTestId("space-tab").filter({ hasText: "Other" })).toHaveAttribute("data-current", "true");
  await expect(page.getByRole("tab", { name: /Investigate flaky e2e/ }).first()).toBeVisible();
});

/** The layout's pull request tabs, and the tab the current space's focused pane shows. */
async function prTabs(): Promise<{ ids: string[]; focused: string }> {
  type Node = { t: string; id: string; active?: string; tabs?: { id: string; kind: string }[]; children?: Node[] };
  const res = await fetch(`${mockUrl}/__mock/layout`);
  const { state } = (await res.json()) as { state: { current_space: string; spaces: { id: string; focus?: string; root?: Node }[] } };
  const panes = (n?: Node): Node[] => (!n ? [] : n.t === "pane" ? [n] : (n.children ?? []).flatMap(panes));
  const all = state.spaces.flatMap((sp) => panes(sp.root));
  const sp = state.spaces.find((x) => x.id === state.current_space);
  return { ids: all.flatMap((p) => p.tabs ?? []).filter((t) => t.kind === "pullrequest").map((t) => t.id), focused: all.find((p) => p.id === sp?.focus)?.active ?? "" };
}

test("a GitHub card's Open PR opens the pull request's tab in the app, focused; pressed again, the same tab", async ({ page }) => {
  await openApp(page);
  await mockPost("notifications/github?quiet=1");
  const press = async () => {
    await page.getByTestId("notification-bell").click();
    const card = page.getByTestId("notification-card").filter({ hasText: "alexwaumann/code-foundry #139" });
    await card.getByTestId("notification-action").filter({ hasText: "Open PR" }).click();
  };
  await press();
  await expect(page.locator('[data-testid="shell-tab"][data-kind="pullrequest"][data-active="true"]')).toContainText("#139");
  const focusedOne = async () => {
    const t = await prTabs();
    return t.ids.length === 1 && t.focused === t.ids[0] ? t.focused : `${String(t.ids.length)} tabs, ${t.focused} focused`;
  };
  await expect.poll(focusedOne).toMatch(/^t-/);
  const first = await focusedOne();
  await run(page, "thread.open", { thread: "s-1", focus: "true" });
  await expect.poll(async () => (await prTabs()).focused).not.toBe(first);
  await press();
  await expect.poll(focusedOne).toBe(first);
  expect((await notifications()).notifications.find((n) => n.title === "Review requested")?.status).toBe("shown");
});
