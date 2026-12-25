import type { Page } from "@playwright/test";

const TYPES: Record<string, string> = { js: "text/javascript", css: "text/css", html: "text/html" };
const FILES = /^\/__cf-pages\/[0-9a-f]{32}\/files\//;

/**
 * The Wails window's native page views, for a browser: the app's own stand-in for them in a
 * development build (src/components/page/browserPageViews.ts, which `make drive` uses too), so a
 * plugin's page runs in the app as it does there.
 *
 * `files`: those of a plugin whose page has more than its HTML, by their paths in its folder, for
 * a package of which the mock sends no files.
 */
export async function nativePages(page: Page, files: Readonly<Record<string, string>> = {}): Promise<{ /** How many documents the shell has asked for. */ documents: () => Promise<number> }> {
  await page.addInitScript(() => { (window as { __cfBrowserPages?: boolean }).__cfBrowserPages = true; });
  await page.route((url) => FILES.test(url.pathname), (route) => {
    const url = new URL(route.request().url());
    const body = files[url.pathname.replace(FILES, "")];
    if (body === undefined) return route.fallback();
    return route.fulfill({ contentType: TYPES[url.pathname.split(".").at(-1) ?? ""] ?? "text/plain", headers: { "Access-Control-Allow-Origin": "*" }, body: body.replaceAll("cf-sdk://v1/", `${url.origin}/__cf-pages/sdk/v1/`) });
  });
  return {
    documents: () => page.evaluate(() => {
      const views = (window as { webkit?: { messageHandlers?: { pageViews?: { documents?: number } } } }).webkit?.messageHandlers?.pageViews;
      return views?.documents ?? 0;
    }),
  };
}
