import { useState, useSyncExternalStore } from "react";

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

const preference = "code-foundry.dedicatedHtml";

function preferred() {
  try {
    return localStorage.getItem(preference) === "on";
  } catch {
    return false;
  }
}

/** Opt in on this Mac. A toggle reloads only this tab, never another open page. */
export function useDedicatedView() {
  const available = usePagePortAvailable();
  const [enabled, setEnabled] = useState(preferred);
  const [failed, setFailed] = useState(false);
  const select = (on: boolean, failure: boolean) => {
    setFailed(failure);
    setEnabled(on);
    try {
      localStorage.setItem(preference, on ? "on" : "off");
    } catch {
      // The selection still applies to the current tab.
    }
  };
  return {
    available,
    active: available && enabled,
    failed,
    fail: () => {
      select(false, true);
    },
    toggle: (on: boolean) => {
      select(on, false);
    },
  };
}
