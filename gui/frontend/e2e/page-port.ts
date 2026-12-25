import type { Page } from "@playwright/test";

/**
 * The Wails window's native page views, for a browser: the app's own stand-in for them in a
 * development build (src/components/page/browserPageViews.ts, which `make drive` uses too), so a
 * plugin's page runs in the app as it does there.
 */
export async function nativePages(page: Page): Promise<{ /** How many documents the shell has asked for. */ documents: () => Promise<number> }> {
  await page.addInitScript(() => { (window as { __cfBrowserPages?: boolean }).__cfBrowserPages = true; });
  return {
    documents: () => page.evaluate(() => {
      const views = (window as { webkit?: { messageHandlers?: { pageViews?: { documents?: number } } } }).webkit?.messageHandlers?.pageViews;
      return views?.documents ?? 0;
    }),
  };
}
