import { configure } from "@testing-library/react";
import { afterAll, vi } from "vitest";

// findBy and waitFor are how a test finds out that something never came, so they are not a
// hang guard (that is testTimeout, vite.config.ts). 5 s holds what comes well within a second on
// an idle machine, on one 4 times slower (docs/notes/slow-suite.md), and a missing element still
// fails soon. vitest's own waits get the same unless a test says otherwise.
const waitLimit = 5_000;
configure({ asyncUtilTimeout: waitLimit });
const { waitFor, waitUntil } = vi;
vi.waitFor = (callback, options) =>
  waitFor(callback, typeof options === "number" ? options : { timeout: waitLimit, ...options });
vi.waitUntil = (callback, options) =>
  waitUntil(callback, typeof options === "number" ? options : { timeout: waitLimit, ...options });

// tiptap's React editor destroys itself on a 1 ms timer once its component unmounts. On a loaded
// machine that timer fired after the file's jsdom was gone ("document is not defined"). A timer
// of the same delay set after the file's last cleanup fires after it, so the file ends after
// every editor it made is destroyed.
afterAll(async () => {
  vi.useRealTimers();
  await new Promise((resolve) => setTimeout(resolve, 1));
});

// Unit tests never load the real Wails runtime. Importing it has side effects: dist/drag.js
// starts a 50ms poll that touches `window`, and index.js fetches /wails/custom.js. Those can
// fire after vitest tears down a file's jsdom environment, which surfaced as a flaky
// "ReferenceError: window is not defined" after all tests passed. There is no Wails host
// under test, so every host call rejects, as it does in a plain browser.
const noHost = () => Promise.reject(new Error("no Wails host in unit tests"));

vi.mock("@wailsio/runtime", () => ({
  Call: { ByID: noHost, ByName: noHost },
  Browser: { OpenURL: noHost },
  Window: { SetTitle: noHost },
  Events: { On: () => () => undefined },
}));

// The app has one TooltipProvider at its root (App.tsx) and Radix tooltips throw outside
// one, so every component render in a unit test gets one too, unless the test passes its
// own wrapper.
vi.mock("@testing-library/react", async (importOriginal) => {
  const rtl = await importOriginal<typeof import("@testing-library/react")>();
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  const render = ((ui: Parameters<typeof rtl.render>[0], options?: Parameters<typeof rtl.render>[1]) => rtl.render(ui, { wrapper: TooltipProvider, ...options })) as typeof rtl.render;
  return { ...rtl, render };
});

// Radix form controls inside a <form> (Switch, Checkbox, Select) measure their trigger
// with ResizeObserver for the hidden native input they render; jsdom has none.
if (!("ResizeObserver" in globalThis)) {
  Object.defineProperty(globalThis, "ResizeObserver", {
    configurable: true,
    writable: true,
    value: class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  });
}

