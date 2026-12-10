import { expect, test, type Page } from "@playwright/test";
import { invokeAs, mockPost, openApp, resetMock, row } from "./fixtures";
import { activeOfKind, paneWith, stripTabs } from "./shell-surfaces";

/**
 * The MCP surface, a tab linked to its thread (docs/notes/mcp-panel.md, docs/sketches/mcp-panel variant B)
 * over the mock's scripted thread s-r1, seeded with the sketch's six servers (mock/mcp.ts):
 * t3-code and github connected, linear needing a login, playwright failed, filesystem
 * connecting, sentry disabled, under the Connected / Failed / Disabled tabs
 * (docs/notes/mcp-panel-tabs.md).
 */

/** The pane holding the MCP tab, beside the thread's. */
const panel = (page: Page) => paneWith(page, "mcp");
const tabs = (page: Page) => stripTabs(panel(page));
const surface = (page: Page) => page.getByTestId("mcp-surface");
const card = (page: Page, name: string) => surface(page).locator(`[data-testid="mcp-card"][data-server="${name}"]`);
const mcpTab = (page: Page, bucket: string) => surface(page).locator(`[data-testid="mcp-tab"][data-bucket="${bucket}"]`);

/** The tabs as shown: label + count, which one is selected, and the shown cards' servers. */
async function expectTabs(page: Page, counts: [number, number, number], active: "connected" | "failed" | "disabled", servers: string[]): Promise<void> {
  await expect(surface(page).getByTestId("mcp-tab")).toHaveText([`Connected ${String(counts[0])}`, `Failed ${String(counts[1])}`, `Disabled ${String(counts[2])}`]);
  await expect(mcpTab(page, active)).toHaveAttribute("aria-selected", "true");
  await expect(surface(page).getByTestId("mcp-card")).toHaveCount(servers.length);
  if (servers.length > 0) expect(await surface(page).getByTestId("mcp-card").evaluateAll((els) => els.map((e) => e.getAttribute("data-server")))).toEqual(servers);
}

async function openThread(page: Page): Promise<void> {
  await mockPost("thread?state=idle");
  await openApp(page);
  await row(page, "s:s-r1").click();
  await expect(page.getByTestId("thread-pane")).toBeVisible();
}

/** The thread's MCP tab, shown in a pane of its own beside the thread's. */
async function expectMcpTab(page: Page): Promise<void> {
  await expect(activeOfKind(page, "mcp")).toHaveCount(1);
  await expect(tabs(page).and(page.locator('[aria-selected="true"]'))).toHaveText("MCP");
  await expect(panel(page).locator('[data-testid="shell-tab"][data-kind="thread"]')).toHaveCount(0);
  await expect(surface(page)).toBeVisible();
}

test.beforeEach(async () => {
  await resetMock();
});

// The cards in every state, the header's check line, the tab counts and their colours, Reconnect and
// the tools toggle per state: src/surfaces/mcp.test.tsx ("shows the header and the servers…").
test("the palette's Show MCP Servers opens the MCP tab beside the thread", async ({ page }) => {
  await openThread(page);
  await page.keyboard.press("Meta+k");
  await page.keyboard.type("Show MCP Servers");
  const palette = page.getByTestId("palette");
  await palette.locator('[data-command="view.open.mcp"]').click();
  await expect(palette).toHaveCount(0);
  await expectMcpTab(page);
  await expectTabs(page, [3, 2, 1], "connected", ["t3-code", "github", "filesystem"]);
});

// Empty tabs and no servers: unit-tested in src/surfaces/mcp.test.tsx

// The chosen tab per panel, reset when the MCP tab closes: unit-tested in src/stores/mcpTabs.test.ts

/** The CLI's view.open.mcp for s-r1, taking the user there: the daemon opens the tab, no intent. */
async function openFromCli(): Promise<void> {
  expect((await invokeAs("s-r1", "view.open.mcp", { focus: "true" })).ok).toBe(true);
}

// Not in the + list, M opening nothing, the thread info card's Open MCP panel, the tools' expand
// and collapse and their hint labels: src/surfaces/mcp.test.tsx.

// Reconnect (Connecting…, then Connected in its tab, the check's words), a refused reconnect's toast, and
// Refresh: unit-tested in src/surfaces/mcp.test.tsx.

// A stopped thread (last status kept, Refresh and Reconnect enabled): src/surfaces/mcp.test.tsx ("a stopped thread keeps its last status…", staleness "Claude not running").

// A check 10 min old going stale (amber line, dashed pills, Refresh as the call to action) and a refresh clearing it: src/surfaces/mcp.test.tsx ("MCP surface staleness").

// A thread Claude never reported for: unit-tested in src/surfaces/mcp.test.tsx.

// Hidden for a page (not in the panel's list, M and the window's open give nothing): src/surfaces/mcp.test.tsx
// ("on a page…"); not in the palette there: the daemon's When (internal/command/commands_mcp_test.go).

/** The DOM edits stretchNames makes, by tab (a tab switch remounts the cards). */
const STRETCH = {
  connected: [
    ['[data-server="t3-code"] [data-testid="mcp-version"]', "v1.2.3-a-prerelease-tag-that-goes-on-and-on-and-on"],
    ['[data-server="github"] [data-testid="mcp-name"]', "my-extremely-long-mcp-server-name-that-keeps-going-and-going-forever"],
    ['[data-server="github"] [data-testid="mcp-tool"] [data-testid="mcp-tool-name"]', "mcp__some_extremely_long_tool_name_that_never_ends_at_all_ok"],
  ],
  failed: [
    ['[data-server="linear"] [data-testid="mcp-name"]', "another_very_long_server_name_with_underscores_everywhere_and_more"],
    ['[data-server="playwright"] [data-testid="mcp-error"]', "Error: connect ECONNREFUSED https://example.com/a/very/long/path/that/has/no/spaces/in/it/at/all"],
  ],
} as const;

/** Stretches the names in the DOM of the shown tab: long names, versions and tool names truncate, never scroll the pane sideways. */
async function stretchNames(page: Page, bucket: keyof typeof STRETCH = "connected"): Promise<void> {
  if (bucket === "connected") {
    await card(page, "github").getByTestId("mcp-tools-toggle").click();
    await expect(card(page, "github").getByTestId("mcp-tool")).toHaveCount(5);
  }
  await page.evaluate((edits) => {
    for (const [sel, text] of edits) {
      const el = document.querySelector<HTMLElement>(sel);
      if (!el) throw new Error(`missing ${sel}`);
      el.textContent = text;
    }
  }, STRETCH[bucket]);
}

/** No sideways scroll, and each named card keeps its pill inside it. */
async function expectPillsInside(page: Page, names: string[]): Promise<void> {
  for (const box of [panel(page).getByTestId("shell-pane-body"), surface(page)]) {
    expect(await box.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
  }
  for (const name of names) {
    const overhang = await card(page, name).evaluate((e) => {
      const pill = e.querySelector('[data-testid="mcp-pill"]');
      if (!pill) throw new Error("no pill");
      return pill.getBoundingClientRect().right - e.getBoundingClientRect().right;
    });
    expect(overhang).toBeLessThanOrEqual(0);
  }
}

test("long names truncate: the status pill stays in the card and the pane never scrolls sideways", async ({ page }) => {
  await openThread(page);
  await openFromCli();
  await expectMcpTab(page);
  await stretchNames(page);
  await expectPillsInside(page, ["t3-code", "github"]);
  // The name wins over the version.
  const t3 = card(page, "t3-code");
  expect(await t3.getByTestId("mcp-name").evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  expect(await t3.getByTestId("mcp-version").evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(true);
  expect(await card(page, "github").getByTestId("mcp-name").evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(true);
  await mcpTab(page, "failed").click();
  await stretchNames(page, "failed");
  await expectPillsInside(page, ["linear", "playwright"]);
});
