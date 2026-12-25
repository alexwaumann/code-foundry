import { useSyncExternalStore } from "react";

export type Port = { postMessage: (packet: Record<string, unknown>) => void };

export function pagePort(): Port | undefined {
  return (window as { webkit?: { messageHandlers?: { pageViews?: Port } } }).webkit?.messageHandlers?.pageViews;
}

function subscribe(listener: () => void) {
  window.addEventListener("cf-page-available", listener);
  return () => {
    window.removeEventListener("cf-page-available", listener);
  };
}

export function usePagePortAvailable() {
  return useSyncExternalStore(subscribe, () => !!pagePort());
}
