import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ShellPaneContext } from "@/shell/paneContext";
import { NativePage, type PageHandle, type PageMessage } from "./NativePage";
import { STAND_MS } from "./standIn";

/**
 * The page a pane showed stands in for the one that takes its place there (standIn.ts): drawn,
 * blocked, saying nothing that counts, until the new one has drawn or the limit has passed.
 */

const tabs = new Set<string>();
vi.mock("@/shell/host", async (orig) => ({ ...(await orig<typeof import("@/shell/host")>()), findTab: (_: string, id: string) => (tabs.has(id) ? { id } : undefined) }));

const messages: Record<string, unknown>[] = [];
const BOX = { x: 10, y: 60, width: 400, height: 300 };
const handles: Record<string, PageHandle | null> = {};
const heard: Record<string, { message: PageMessage; present: boolean }[]> = { a: [], b: [], c: [] };
// One function per page, as a host's: another would mount the document again.
const attachA = (h: PageHandle | null) => { handles.a = h; if (h) h.document.fit = true; };
const attachB = (h: PageHandle | null) => { handles.b = h; if (h) h.document.fit = true; };
const hearA = (message: PageMessage) => { heard.a?.push({ message, present: handles.a?.present() ?? false }); };
const hearB = (message: PageMessage) => { heard.b?.push({ message, present: handles.b?.present() ?? false }); };
const attachC = (h: PageHandle | null) => { handles.c = h; if (h) h.document.fit = true; };
const hearC = (message: PageMessage) => { heard.c?.push({ message, present: handles.c?.present() ?? false }); };
const attaches = { a: attachA, b: attachB, c: attachC };
const hears = { a: hearA, b: hearB, c: hearC };

beforeEach(() => {
  messages.length = 0;
  heard.a = [];
  heard.b = [];
  heard.c = [];
  tabs.clear();
  tabs.add("t-a").add("t-b").add("t-c");
  // The limit is time: the test's own clock, for what standIn.ts reads and the frames alike, so
  // that a busy machine between two steps cannot run it out.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date", "requestAnimationFrame", "cancelAnimationFrame"] });
  vi.stubGlobal("webkit", { messageHandlers: { pageViews: { postMessage: (m: Record<string, unknown>) => messages.push(m) } } });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ ...BOX, top: BOX.y, left: BOX.x, right: BOX.x + BOX.width, bottom: BOX.y + BOX.height, toJSON: () => ({}) });
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([BOX] as unknown as DOMRectList);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type Page = "drawn" | "loading" | "behind" | "gone";
type Shows = { a?: Page; b?: Page; c?: Page; opening?: boolean; own?: boolean };

/** Tabs a, b and c of pane p-1, with the same package's pages (one group). */
function Pane({ a = "gone", b = "gone", c = "gone", opening = false, own = false }: Shows) {
  const page = (tab: "a" | "b" | "c", shows: Page) => shows !== "gone" && (
    <ShellPaneContext.Provider value={{ paneId: "p-1", tabId: `t-${tab}`, focused: true, background: shows === "behind" }}>
      <NativePage srcDoc="<p>page</p>" packageSession="s-1" group="g" attach={attaches[tab]} scheme="dark" background="black" name={`Page ${tab}`} testId={`page-${tab}`}
        blocked={shows === "loading"} backgrounded={shows === "behind"} onEnter={() => {}} onMessage={hears[tab]} onLoad={() => {}} onFailed={() => {}} />
    </ShellPaneContext.Provider>
  );
  return (
    <section data-pane-id="p-1">
      {page("a", a)}
      {page("b", b)}
      {page("c", c)}
      {opening && <div data-page-opening="" />}
      {own && <p>The app&apos;s own view</p>}
    </section>
  );
}

/** Two frames on the test's clock (16 ms each), and what they scheduled. */
const frames = () => act(() => vi.advanceTimersByTimeAsync(32));
const idOf = (tab: "a" | "b" | "c") => handles[tab]?.id ?? "";
const layouts = (tab: "a" | "b" | "c") => messages.filter((m) => m.type === "layout" && m.id === idOf(tab));
const hidden = (m: Record<string, unknown> | undefined) => m?.w === 0 && m.h === 0;
const standing = () => document.querySelector("section[data-pane-id]")?.hasAttribute("data-page-standing");
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
function say(tab: "a" | "b", present: boolean) {
  const packet = { type: "message", origin: "null", json: JSON.stringify({ type: "cf:view:act", key: "go" }) };
  act(() => { window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id: idOf(tab), packet, present, press: present ? 1 : 0 } })); });
}

describe("the page a pane showed", () => {
  it("stands in, blocked, for another tab's page until that has drawn, and what it says counts for nothing", async () => {
    const view = render(<Pane a="drawn" />);
    await frames();
    const a = idOf("a");
    view.rerender(<Pane a="behind" b="loading" />);
    await frames();
    expect(hidden(layouts("a").at(-1))).toBe(false);
    expect(layouts("a").at(-1)).toMatchObject({ x: BOX.x, y: BOX.y, w: BOX.width, h: BOX.height, blocked: true });
    expect(standing()).toBe(true);
    // The new page is laid out, unseen behind it.
    expect(layouts("b").at(-1)).toMatchObject({ w: BOX.width, blocked: true, held: true });
    say("a", true);
    expect(heard.a).toEqual([expect.objectContaining({ present: false })]);
    expect(heard.b).toEqual([]);
    view.rerender(<Pane a="behind" b="drawn" />);
    await frames();
    expect(layouts("b").at(-1)).toMatchObject({ blocked: false });
    expect(layouts("b").at(-1)).not.toHaveProperty("held");
    expect(hidden(messages.filter((m) => m.type === "layout" && m.id === a).at(-1))).toBe(true);
    expect(standing()).toBe(false);
  });

  it("stands in no longer than the limit, and the new page then shows as it always has", async () => {
    const view = render(<Pane a="drawn" />);
    await frames();
    view.rerender(<Pane a="behind" b="loading" />);
    await frames();
    expect(standing()).toBe(true);
    await wait(STAND_MS + 20);
    await frames();
    expect(hidden(layouts("a").at(-1))).toBe(true);
    expect(layouts("b").at(-1)).toMatchObject({ blocked: true });
    expect(layouts("b").at(-1)).not.toHaveProperty("held");
    expect(standing()).toBe(false);
  });

  it.each<[string, Shows]>([
    ["for a tab that the app draws itself", { a: "behind", own: true }],
    ["for a tab whose page is drawn already", { a: "behind", b: "drawn" }],
  ])("goes at once %s", async (_, next) => {
    const view = render(<Pane a="drawn" />);
    await frames();
    view.rerender(<Pane {...next} />);
    await act(() => Promise.resolve());
    expect(hidden(layouts("a").at(-1))).toBe(true);
    expect(standing()).toBe(false);
  });

  it("does not stand in when its tab is closed for good", async () => {
    const view = render(<Pane a="drawn" />);
    await frames();
    const a = idOf("a");
    tabs.delete("t-a");
    view.rerender(<Pane opening />);
    await act(() => Promise.resolve());
    expect(standing()).toBe(false);
    expect(hidden(messages.filter((m) => m.type === "layout" && m.id === a).at(-1))).toBe(true);
  });

  it("left for another target in its tab, stands in until the tab takes it back and has drawn it", async () => {
    const view = render(<Pane a="drawn" />);
    await frames();
    const a = idOf("a");
    // The tab opens its new target: no page of its own there yet.
    view.rerender(<Pane opening />);
    await act(() => Promise.resolve());
    expect(standing()).toBe(true);
    expect(messages.filter((m) => m.type === "layout" && m.id === a).some(hidden)).toBe(false);
    // The new target's page takes the same document, and draws.
    view.rerender(<Pane a="loading" />);
    await frames();
    expect(idOf("a")).toBe(a);
    view.rerender(<Pane a="drawn" />);
    await frames();
    expect(standing()).toBe(false);
    expect(messages.filter((m) => m.type === "layout" && m.id === a).some(hidden)).toBe(false);
  });

  it("ends without hiding it when its own tab comes back and lays it out, drawn or under a dialog", async () => {
    const view = render(<Pane a="drawn" />);
    await frames();
    const a = idOf("a");
    view.rerender(<Pane a="behind" b="loading" />);
    await frames();
    expect(standing()).toBe(true);
    // Back to A within the limit, while a dialog is open over it: laid out, not drawn.
    view.rerender(<Pane a="loading" b="behind" />);
    await frames();
    expect(standing()).toBe(false);
    await wait(STAND_MS + 20);
    expect(messages.filter((m) => m.type === "layout" && m.id === a).some(hidden)).toBe(false);
    expect(layouts("a").at(-1)).toMatchObject({ w: BOX.width, h: BOX.height });
  });

  it("stands no longer than the limit from the first of quick changes, tab after tab", async () => {
    const view = render(<Pane a="drawn" />);
    await frames();
    const a = idOf("a");
    view.rerender(<Pane a="behind" b="loading" />);
    await wait(STAND_MS - 50);
    view.rerender(<Pane a="behind" b="behind" c="loading" />);
    await frames();
    expect(standing()).toBe(true);
    await wait(60);
    expect(hidden(messages.filter((m) => m.type === "layout" && m.id === a).at(-1))).toBe(true);
    expect(standing()).toBe(false);
  });

  it("goes at once when what drew it goes meanwhile (the plugin stopped, its trust ended)", async () => {
    const view = render(<Pane a="drawn" />);
    await frames();
    const a = idOf("a");
    view.rerender(<Pane a="behind" b="loading" />);
    await frames();
    expect(standing()).toBe(true);
    view.rerender(<Pane b="loading" />);
    await act(() => Promise.resolve());
    expect(standing()).toBe(false);
    expect(hidden(messages.filter((m) => m.type === "layout" && m.id === a).at(-1))).toBe(true);
    // And the page behind it shows.
    await frames();
    expect(layouts("b").at(-1)).not.toHaveProperty("held");
  });

  it.each(["failed", "missing"])("lets a page held behind it show once that page has %s", async (type) => {
    const view = render(<Pane a="drawn" />);
    await frames();
    view.rerender(<Pane a="behind" b="loading" />);
    await frames();
    expect(layouts("b").at(-1)).toMatchObject({ held: true });
    act(() => { window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id: idOf("b"), packet: { type, url: "cf-package://x/missing.js", reason: "gone" } } })); });
    await frames();
    expect(standing()).toBe(false);
    expect(layouts("b").at(-1)).not.toHaveProperty("held");
  });
});
