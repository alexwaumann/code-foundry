// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HIDDEN_LAYOUT_MS, NativePage, WINDOWED_MS, type PageHandle } from "./NativePage";

/**
 * A page that has put an element in full screen hides the app's window: WebKit has moved it into a
 * window of its own (gui/pageview_darwin.m). What the app is to show for a message of the page, a
 * chord the user pressed in it, waits until the window says that the page has left full screen.
 */

const messages: Record<string, unknown>[] = [];

beforeEach(() => {
  messages.length = 0;
  vi.stubGlobal("webkit", { messageHandlers: { pageViews: { postMessage: (m: Record<string, unknown>) => messages.push(m) } } });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A plugin's page whose every message `onMessage` handles, as PluginPageBody does a chord. */
function mount(onMessage: (port: PageHandle) => void) {
  let port: PageHandle | null = null;
  const view = render(
    <NativePage srcDoc="<p>player</p>" fullscreen attach={(h) => { if (h) port = h; }} scheme="dark" background="black" name="clip.mp4" testId="page" blocked={false}
      onEnter={() => {}} onMessage={() => { if (port) onMessage(port); }} onLoad={() => {}} onFailed={() => {}} />,
  );
  const id = String(messages.find((m) => m.type === "mount")?.id);
  const tell = (packet: object, present = false) => {
    act(() => { window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id, packet, present } })); });
  };
  return {
    view,
    tell,
    /** A message of the page that came with the user's key press in it. */
    press: () => { tell({ type: "message", origin: "null", json: "{}" }, true); },
    fullscreen: (on: boolean) => { tell({ type: "fullscreen", on }); },
    /** How many times the shell asked the window to end the page's full screen. */
    asked: () => messages.filter((m) => m.id === id && m.type === "windowed").length,
    port: () => port,
  };
}

describe("what a page's message shows in the app, with the page in full screen", () => {
  it("runs at once while the page is not in full screen", () => {
    const ran: boolean[] = [];
    const page = mount((port) => { port.windowed(() => { ran.push(port.present()); }); });
    page.press();
    expect(ran).toEqual([true]);
    expect(page.asked()).toBe(0);
  });

  it("asks the window to end it, and runs once the page has left it, with the input of the message", () => {
    const ran: boolean[] = [];
    const page = mount((port) => { port.windowed(() => { ran.push(port.present()); }); });
    page.fullscreen(true);
    page.press();
    expect(ran).toEqual([]);
    expect(page.asked()).toBe(1);
    // WebKit's states on the way in and out: still in full screen.
    page.fullscreen(true);
    expect(ran).toEqual([]);
    page.fullscreen(false);
    expect(ran).toEqual([true]);
    // That was the message's: the next message samples its own.
    expect(page.port()?.present()).toBe(false);
    page.press();
    expect(ran).toEqual([true, true]);
    expect(page.asked()).toBe(1);
  });

  it("runs what waits together in the order it came, for one ask", () => {
    const ran: number[] = [];
    let n = 0;
    const page = mount((port) => { const i = ++n; port.windowed(() => { ran.push(i); }); });
    page.fullscreen(true);
    page.press();
    page.press();
    expect(page.asked()).toBe(1);
    page.fullscreen(false);
    expect(ran).toEqual([1, 2]);
  });

  it("runs it all the same when the page has not left full screen in time", () => {
    vi.useFakeTimers();
    const ran: boolean[] = [];
    const page = mount((port) => { port.windowed(() => { ran.push(port.present()); }); });
    page.fullscreen(true);
    page.press();
    act(() => { vi.advanceTimersByTime(WINDOWED_MS - 1); });
    expect(ran).toEqual([]);
    act(() => { vi.advanceTimersByTime(1); });
    expect(ran).toEqual([true]);
    page.fullscreen(false);
    expect(ran).toEqual([true]);
  });

  it("runs nothing once the page has gone", () => {
    vi.useFakeTimers();
    const ran: boolean[] = [];
    const page = mount((port) => { port.windowed(() => { ran.push(port.present()); }); });
    page.fullscreen(true);
    page.press();
    page.view.unmount();
    page.fullscreen(false);
    act(() => { vi.advanceTimersByTime(WINDOWED_MS); });
    expect(ran).toEqual([]);
  });
});

describe("what covers a page in full screen without a chord of the user's", () => {
  /** The app's window behind the page's full screen: its document is hidden and gets no animation frames. */
  function hide(hidden: boolean) {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  }
  const frames: FrameRequestCallback[] = [];
  beforeEach(() => {
    frames.length = 0;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => frames.push(f));
    vi.stubGlobal("cancelAnimationFrame", (n: number) => { frames[n - 1] = () => {}; });
  });
  afterEach(() => {
    Reflect.deleteProperty(document, "hidden");
    for (const box of document.querySelectorAll("[data-page-input]")) box.remove();
  });
  const blockedLayouts = () => messages.filter((m) => m.type === "layout" && m.blocked === true).length;
  /** A dialog that a thread or the menu bar opened: no key went through the page for it. */
  const dialog = async () => {
    const box = document.body.appendChild(document.createElement("div"));
    box.setAttribute("data-page-input", "block");
    await act(async () => { await Promise.resolve(); });
  };

  it("reaches the window on a timer, which then ends the full screen as for any cover", async () => {
    const page = mount(() => {});
    page.fullscreen(true);
    hide(true);
    await dialog();
    expect(blockedLayouts()).toBe(0);
    act(() => { vi.advanceTimersByTime(HIDDEN_LAYOUT_MS); });
    expect(blockedLayouts()).toBe(1);
    expect(frames).toHaveLength(0);
  });

  it("does not wait for a frame asked for just before the window was hidden", async () => {
    const page = mount(() => {});
    page.fullscreen(true);
    await dialog();
    expect(frames).toHaveLength(1);
    hide(true);
    act(() => { vi.advanceTimersByTime(HIDDEN_LAYOUT_MS); });
    expect(blockedLayouts()).toBe(1);
  });

  it("goes back to frames once the window is shown again", async () => {
    const page = mount(() => {});
    page.fullscreen(true);
    hide(true);
    hide(false);
    await dialog();
    act(() => { vi.advanceTimersByTime(HIDDEN_LAYOUT_MS); });
    expect(blockedLayouts()).toBe(0);
    act(() => { frames.at(-1)?.(0); });
    expect(blockedLayouts()).toBe(1);
  });
});
