import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

/**
 * The scrolling of a page whose target changes (src/components/plugin/pageClient.js), where the
 * browser sends the scroll events, one a frame, and sizes the content. The rest of the contract
 * is in src/pagelib/target.test.tsx.
 */

interface Place { x: number; y: number }
interface Host { saved: [instance: string, y: number][]; show: (instance: string, more?: { scroll?: Place; location?: object }) => void }

// Runs before the client, which hands its port to the window it is in. As the app's shell does,
// it keeps each target's place, and sends it each time with how many writes of it it has.
function host() {
  const self: Host = { saved: [], show: () => {} };
  const places: Record<string, { scroll?: Place; writes: number }> = {};
  Object.assign(window, { host: self });
  addEventListener("message", (e) => {
    const port = e.ports[0];
    if (e.data !== "cf:view:connect" || !port) return;
    let version = 0;
    self.show = (instance, more) => {
      const kept = places[instance] ??= { scroll: more?.scroll, writes: 0 };
      port.postMessage({ type: "cf:view:snapshot", instance, inHostTab: true, version: ++version, model: {}, location: null, state: null, draft: null, reads: [], commands: [], actions: [], requests: [], events: [], scheme: "dark", theme: {}, ...more, ...kept });
    };
    port.onmessage = ({ data }: MessageEvent<{ type: string; instance: string; write: number } & Place>) => {
      if (data.type === "cf:view:scroll") {
        self.saved.push([data.instance, data.y]);
        places[data.instance] = { scroll: { x: data.x, y: data.y }, writes: data.write };
      }
      if (data.type === "cf:view:ready") self.show("a");
    };
  });
}

const show = (page: Page, instance: string, more: Parameters<Host["show"]>[1] = {}) => page.evaluate(([instance, more]) => { (window as unknown as { host: Host }).host.show(instance, more); }, [instance, more] as const);
const saved = (page: Page) => page.evaluate(() => (window as unknown as { host: Host }).host.saved);
const at = (page: Page) => page.evaluate(() => scrollY);
/** Every scroll event and size that was due has come. */
const frames = (page: Page) => page.evaluate(() => new Promise<void>((resolve) => { requestAnimationFrame(() => { requestAnimationFrame(() => { requestAnimationFrame(() => { resolve(); }); }); }); }));

test.beforeEach(async ({ page }) => {
  const client = ["../../../internal/bridge/calls.js", "../src/components/plugin/pageFind.js", "../src/components/plugin/pageClient.js"].map((file) => readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8")).join("");
  await page.route("**/target-page", (route) => route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><script>(${host.toString()})()</script><script>${client}</script><main style="height:8000px"></main>
      <script>cfView.subscribe((s) => { document.title = s.instance; if (s.location) scrollTo({ top: s.location.line * 20 }); })</script>`,
  }));
  await page.goto("/target-page");
  await expect(page).toHaveTitle("a");
});

test("each target has its own place, from the top", async ({ page }) => {
  await page.evaluate(() => { scrollTo(0, 3000); });
  await frames(page);
  await show(page, "b");
  await expect(page).toHaveTitle("b");
  await frames(page);
  expect(await at(page)).toBe(0);
  expect((await saved(page)).filter(([instance]) => instance === "b")).toEqual([]);
  expect((await saved(page)).at(-1)).toEqual(["a", 3000]);
  await show(page, "a");
  await expect.poll(() => at(page)).toBe(3000);
  await frames(page);
  expect((await saved(page)).at(-1)).toEqual(["a", 3000]);
});

test("a place waits for its content only as long as its target is shown", async ({ page }) => {
  const height = (px: number) => page.evaluate((px) => { (document.querySelector("main") as HTMLElement).style.height = `${String(px)}px`; }, px);
  await height(100);
  await show(page, "b", { scroll: { x: 0, y: 2000 } });
  await frames(page);
  expect(await at(page)).toBe(0);
  await show(page, "c");
  await expect(page).toHaveTitle("c");
  await height(8000);
  await frames(page);
  expect(await at(page)).toBe(0);
  expect(await saved(page)).toEqual([]);
  await show(page, "b");
  await expect.poll(() => at(page)).toBe(2000);
});

test("a page that scrolls to its new target's line stays there, and that is its place", async ({ page }) => {
  await page.evaluate(() => { scrollTo(0, 3000); });
  await frames(page);
  await show(page, "b", { location: { line: 60, seq: 1 }, scroll: { x: 0, y: 5000 } });
  await frames(page);
  expect(await at(page)).toBe(1200);
  expect((await saved(page)).at(-1)).toEqual(["b", 1200]);
});

test("the last scroll of a target is saved for it, though the change comes before the event", async ({ page }) => {
  await page.evaluate(() => {
    scrollTo(0, 700);
    (window as unknown as { host: Host }).host.show("b");
  });
  await expect(page).toHaveTitle("b");
  await frames(page);
  expect(await saved(page)).toEqual([["a", 700]]);
  expect(await at(page)).toBe(0);
});
