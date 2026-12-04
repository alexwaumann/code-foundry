import { expect, test, type Page } from "@playwright/test";
import { appPath, CF, holdThreads, mockPost, mockUrl, resetMock, threadsOpenAsTabs } from "./fixtures";

/**
 * SHOTS=<dir>: the strips that overflow (docs/notes/sidebar-strips-overflow.md), WebKit, dark and
 * light: the sidebar with Working, Snoozed and Archived all open; the top bar with twelve spaces;
 * a collapsed pane's rail holding 26 tabs. The behaviour is tested in archive.spec.ts,
 * shell-spaces.spec.ts and shell-collapse.spec.ts.
 */

type Tab = Record<string, unknown> & { id: string };
type Node = { t: "pane"; id: string; tabs: Tab[]; active: string; collapsed?: boolean } | { t: "split"; id: string; dir: "row" | "col"; kids: Node[]; sizes: number[] };

const thread = (id: string): Tab => ({ id: `t-${id}`, kind: "thread", thread: id });
const pane = (id: string, tabs: Tab[], active = tabs[0]?.id ?? ""): Node => ({ t: "pane", id, tabs, active });

async function seed(spaces: { id: string; name: string; root: Node | null; focus?: string }[], current: string): Promise<void> {
  const state = { v: 1, spaces: spaces.map((s) => ({ mru: [], focus: "", ...s })), current_space: current, default_space: current };
  const res = await fetch(`${mockUrl}/__mock/layout`, { method: "POST", body: JSON.stringify(state) });
  expect(res.ok).toBe(true);
}

async function open(page: Page, scheme: "dark" | "light"): Promise<void> {
  await page.emulateMedia({ colorScheme: scheme });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${appPath}&shell=1`);
  await expect(page.getByTestId("shell-grid")).toBeVisible();
  // Away from every control, so no tooltip or hover tint shows.
  await page.mouse.move(900, 500);
}

test.beforeEach(async () => {
  await resetMock();
  await threadsOpenAsTabs();
});

for (const scheme of ["dark", "light"] as const) {
  test(`sidebar strips screenshots (${scheme})`, async ({ page }, info) => {
    const shots = process.env.SHOTS;
    test.skip(!shots || info.project.name !== "webkit", "SHOTS=<dir> with WebKit only");
    const at = (name: string) => `${shots ?? ""}/${name}${scheme === "light" ? "-light" : ""}.png`;

    // The sidebar: 30 idle, 15 busy, 10 saved for later, 10 archived; all three footers open.
    await mockPost("threads?project=repo-cf&count=30&status=idle&prefix=Idle");
    await holdThreads(...((await mockPost("threads?project=repo-cf&count=15&status=busy&prefix=Job")) as string[]));
    for (const id of (await mockPost("threads?project=repo-cf&count=10&status=idle&prefix=Later")) as string[]) await mockPost(`thread/snooze?id=${id}&save=true`);
    for (const id of (await mockPost("threads?project=repo-cf&count=10&status=idle&prefix=Old")) as string[]) await mockPost(`thread/archive?id=${id}`);

    // Twelve spaces, the last one current; it holds a pane of 26 tabs collapsed beside s-1's thread.
    const many: Tab[] = Array.from({ length: 26 }, (_, i) => ({ id: `t-f-${String(i)}`, kind: "file", thread: "s-1", params: { project: "repo-cf", base: CF, path: `notes/n${String(i)}.md` }, title: `n${String(i)}.md` }));
    const root: Node = { t: "split", id: "s-r", dir: "row", kids: [{ ...pane("p-a", many, many.at(-1)?.id), collapsed: true } as Node, pane("p-m", [thread("s-1")])], sizes: [0.3, 0.7] };
    const spaces = Array.from({ length: 12 }, (_, i) => ({ id: i === 11 ? "sp-main" : `sp-${String(i + 1)}`, name: `Workspace ${String(i + 1)}`, root: i === 11 ? root : null, focus: i === 11 ? "p-m" : "" }));
    await seed(spaces, "sp-main");

    await open(page, scheme);
    for (const section of ["snoozed", "archived"]) {
      const header = page.getByTestId(`${section}-header`);
      await header.click();
      await expect(header).toHaveAttribute("aria-expanded", "true");
    }
    await page.mouse.move(900, 500);
    await expect(page.locator('[data-testid="shell-rail"][data-pane-id="p-a"]')).toBeVisible();
    await page.screenshot({ path: at("strips-window") });
    const sidebar = await page.getByTestId("sidebar").boundingBox();
    if (sidebar) await page.screenshot({ path: at("strips-sidebar"), clip: { x: 0, y: 0, width: sidebar.width, height: 800 } });
    await page.screenshot({ path: at("strips-top-bar"), clip: { x: 0, y: 0, width: 1280, height: 56 } });
    const rail = await page.locator('[data-testid="shell-rail"][data-pane-id="p-a"]').boundingBox();
    if (rail) await page.screenshot({ path: at("strips-rail"), clip: { x: rail.x - 12, y: 0, width: 240, height: 800 } });
  });
}
