import { afterEach, describe, expect, it, vi } from "vitest";
import { followWindowKey, isWindowKey, onWindowKeyChange, type KeyHost } from "./windowKey";
import { isPageAttended, isPageFocused, onPageStateChange, PAGE_STATE_SETTLE_MS } from "./stream";

/** A host whose key events the test sends, and whose first answer it gives when it likes. */
function fakeHost() {
  let send: ((key: boolean) => void) | null = null;
  let answer: (key: boolean) => void = () => undefined;
  const host: KeyHost = {
    onKey: (cb) => {
      send = cb;
      return () => {
        send = null;
      };
    },
    isKey: () => new Promise<boolean>((resolve) => { answer = resolve; }),
  };
  return {
    host,
    key: (key: boolean) => { send?.(key); },
    answer: async (key: boolean) => {
      answer(key);
      await Promise.resolve();
    },
  };
}

/** The shell's document: whether it has the keyboard. */
function shellHasFocus(focused: boolean): void {
  vi.spyOn(document, "hasFocus").mockReturnValue(focused);
}

let stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops) stop();
  stops = [];
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("isWindowKey", () => {
  it("is the document's focus with no host (a browser)", () => {
    shellHasFocus(true);
    expect(isWindowKey()).toBe(true);
    shellHasFocus(false);
    expect(isWindowKey()).toBe(false);
  });

  it("is the host's word once it has one: a page with the keyboard leaves the window key", async () => {
    const h = fakeHost();
    stops.push(followWindowKey(h.host));
    shellHasFocus(true);
    await h.answer(true);
    // The keyboard goes into a page's web view: the shell's document loses it, the window does not.
    shellHasFocus(false);
    expect(isWindowKey()).toBe(true);
    expect(isPageFocused()).toBe(true);
    expect(isPageAttended()).toBe(true);
    // Another app takes the key window, with no focus or blur in the shell's document.
    h.key(false);
    expect(isWindowKey()).toBe(false);
    expect(isPageAttended()).toBe(false);
    h.key(true);
    expect(isWindowKey()).toBe(true);
  });

  it("keeps an event over the first answer, which may have been asked before it", async () => {
    const h = fakeHost();
    stops.push(followWindowKey(h.host));
    h.key(false);
    await h.answer(true);
    expect(isWindowKey()).toBe(false);
  });

  it("goes back to the document once it stops following", async () => {
    const h = fakeHost();
    const stop = followWindowKey(h.host);
    await h.answer(true);
    shellHasFocus(false);
    expect(isWindowKey()).toBe(true);
    stop();
    expect(isWindowKey()).toBe(false);
  });
});

describe("onWindowKeyChange", () => {
  it("calls back for the host's events, and for the window's focus and blur", async () => {
    const h = fakeHost();
    stops.push(followWindowKey(h.host));
    const cb = vi.fn();
    stops.push(onWindowKeyChange(cb));
    await h.answer(true);
    expect(cb).toHaveBeenCalledTimes(1);
    h.key(true); // no change: no call
    h.key(false);
    window.dispatchEvent(new Event("blur"));
    expect(cb).toHaveBeenCalledTimes(3);
  });
});

describe("onPageStateChange with a host", () => {
  it("tells of another app taking the window while a page has the keyboard, and not of the keyboard going into the page", async () => {
    vi.useFakeTimers();
    const h = fakeHost();
    stops.push(followWindowKey(h.host));
    shellHasFocus(true);
    await h.answer(true);
    const seen: boolean[] = [];
    stops.push(onPageStateChange(() => { seen.push(isPageFocused()); }));
    // A click into a page: the shell's window blurs, the window stays key.
    shellHasFocus(false);
    window.dispatchEvent(new Event("blur"));
    vi.advanceTimersByTime(PAGE_STATE_SETTLE_MS);
    expect(seen).toEqual([true]);
    // Another app: only the host says so.
    h.key(false);
    vi.advanceTimersByTime(PAGE_STATE_SETTLE_MS);
    expect(seen).toEqual([true, false]);
    // Back to the page.
    h.key(true);
    vi.advanceTimersByTime(PAGE_STATE_SETTLE_MS);
    expect(seen).toEqual([true, false, true]);
  });
});
