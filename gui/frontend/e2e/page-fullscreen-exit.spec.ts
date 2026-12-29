import { readFileSync } from "node:fs";
import { expect, test, type Frame, type Page } from "@playwright/test";

/**
 * The script with which the window takes a page out of full screen when the app is to show
 * something over it (gui/pagefullscreen.js), in a page of its own as a page view has it, in the
 * WebKit of the tests. Its world, and what a page puts in its own, is the host's test
 * (pagefullscreen_darwin_test.go); what the Mac's full-screen window does with the view is a check
 * by hand in the real window.
 */
const exit = readFileSync(new URL("../../pagefullscreen.js", import.meta.url), "utf8");

const TOP = "http://top.localhost/";
const OTHER = "http://other.localhost/";

const page = `<!doctype html>
<div id="outer"><button id="outer-go">Outer</button><div id="inner"><button id="inner-go">Inner</button></div></div>
<iframe id="same" src="${TOP}frame" allow="fullscreen"></iframe>
<iframe id="other" src="${OTHER}frame" allow="fullscreen"></iframe>
<script>
  for (const id of ["outer", "inner"]) document.getElementById(id + "-go").onclick = () => document.getElementById(id).requestFullscreen();
</script>`;

const frame = `<!doctype html>
<div id="player"><button id="go">Full screen</button></div>
<script>document.getElementById("go").onclick = () => document.getElementById("player").requestFullscreen();</script>`;

test.beforeEach(async ({ page: tab }) => {
  await tab.route(/^http:\/\/(top|other)\.localhost\//, (route) =>
    route.fulfill({ contentType: "text/html", body: new URL(route.request().url()).pathname === "/frame" ? frame : page }));
  await tab.goto(TOP);
});

/** The id of the element in full screen in frame, or null. */
const inFullScreen = (frame: Frame) => frame.evaluate(() => document.fullscreenElement?.id ?? null);
const leave = (tab: Page) => tab.evaluate(`(async () => {\n${exit}\n})()`);

test("elements in full screen inside one another all leave it", async ({ page: tab }) => {
  await tab.locator("#outer-go").click();
  await expect.poll(() => inFullScreen(tab.mainFrame())).toBe("outer");
  await tab.locator("#inner-go").click();
  await expect.poll(() => inFullScreen(tab.mainFrame())).toBe("inner");

  await leave(tab);
  expect(await inFullScreen(tab.mainFrame())).toBeNull();
});

for (const [name, id] of [["of the page's origin", "same"], ["of another origin", "other"]] as const) {
  test(`an element in full screen in a frame ${name} leaves it with the page`, async ({ page: tab }) => {
    const inner = tab.frameLocator(`#${id}`);
    const framed = tab.frame({ url: id === "same" ? `${TOP}frame` : `${OTHER}frame` });
    if (!framed) throw new Error(`no frame ${id}`);
    await inner.locator("#go").click();
    await expect.poll(() => inFullScreen(framed)).toBe("player");
    expect(await inFullScreen(tab.mainFrame())).toBe(id);

    await leave(tab);
    expect(await inFullScreen(framed)).toBeNull();
    expect(await inFullScreen(tab.mainFrame())).toBeNull();
  });
}
