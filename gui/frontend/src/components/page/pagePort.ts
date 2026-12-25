import { useSyncExternalStore } from "react";
import { inHost } from "@/api/host";

export type Port = {
  postMessage: (packet: Record<string, unknown>) => void;
  /** A browser's stand-in for the window's (browserPageViews.ts) draws documents, not pages at an address. */
  documentsOnly?: boolean;
};

export function pagePort(): Port | undefined {
  return (window as { webkit?: { messageHandlers?: { pageViews?: Port } } }).webkit?.messageHandlers?.pageViews;
}

function subscribe(listener: () => void) {
  window.addEventListener("cf-page-available", listener);
  return () => {
    window.removeEventListener("cf-page-available", listener);
  };
}

/** `addresses`: a page at an address, too (an HTML file, a verified preview), and not only a document. */
export function usePagePortAvailable(what: "documents" | "addresses" = "documents") {
  return useSyncExternalStore(subscribe, () => {
    const port = pagePort();
    return !!port && (what === "documents" || !port.documentsOnly);
  });
}

/**
 * Development builds: the window's page views in a plain browser (browserPageViews.ts), when the
 * address has `pages` (`make drive`) or e2e's nativePages asked. Never in the window, whose own
 * arrive after the shell has loaded; and a production build has none of it. An entry awaits it
 * before it draws, so that a page finds the port as it would in the window.
 */
export async function offerBrowserPageViews(): Promise<void> {
  if (!import.meta.env.DEV || inHost()) return;
  if (!new URLSearchParams(location.search).has("pages") && !window.__cfBrowserPages) return;
  (await import("./browserPageViews")).installBrowserPageViews();
}
