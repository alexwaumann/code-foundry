import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ShellPaneContext } from "@/shell/paneContext";
import { pageCachePolicy } from "@/shell/pageCache";
import { resetLayout, useLayoutStore, type LayoutState } from "@/stores/layout";
import { NativePage, type PageHandle } from "./NativePage";
import { FAMILY_STAND_MS, STAND_MS } from "./standIn";

/**
 * A move between two plugins' views of one family in the same tab (the Projects tab): the page
 * before stands in longer (standIn.ts), and its document waits for a move back as long as the page
 * cache keeps a hidden page, one per tab (pageDocuments.ts, Keep). What one plugin's two views do
 * is PluginPageBody.test.tsx's (the document is carried).
 */

const messages: Record<string, unknown>[] = [];
const BOX = { x: 10, y: 60, width: 400, height: 300 };
type Plugin = "x" | "y" | "z";
const handles: Partial<Record<Plugin, PageHandle | null>> = {};
const attaches = Object.fromEntries((["x", "y", "z"] as const).map((p) => [p, (h: PageHandle | null) => { handles[p] = h; if (h) h.document.fit = true; }])) as Record<Plugin, (h: PageHandle | null) => void>;

/** Pane p-1 with tabs t-a and t-b, showing `active`. */
function showing(active: string, tabs = ["t-a", "t-b"]) {
  useLayoutStore.setState({
    panes: { "p-1": { active, tabIds: tabs } },
    tabs: Object.fromEntries(tabs.map((id) => [id, { id }])),
  } as unknown as Partial<LayoutState>);
}

beforeEach(() => {
  messages.length = 0;
  showing("t-a");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date", "requestAnimationFrame", "cancelAnimationFrame"] });
  vi.stubGlobal("webkit", { messageHandlers: { pageViews: { postMessage: (m: Record<string, unknown>) => messages.push(m) } } });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ ...BOX, top: BOX.y, left: BOX.x, right: BOX.x + BOX.width, bottom: BOX.y + BOX.height, toJSON: () => ({}) });
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([BOX] as unknown as DOMRectList);
});

afterEach(() => {
  cleanup();
  resetLayout();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Tab t-a of pane p-1 with plugin `plugin`'s view of the family, drawn or not yet; none while one opens. */
function Tab({ plugin, drawn = true, family = "projects" }: { plugin?: Plugin; drawn?: boolean; family?: string }) {
  return (
    <section data-pane-id="p-1">
      {plugin ? (
        <ShellPaneContext.Provider value={{ paneId: "p-1", tabId: "t-a", focused: true }}>
          <NativePage key={plugin} srcDoc={`<p>${plugin}</p>`} packageSession={`s-${plugin}`} group={`g-${plugin}`} family={family} attach={attaches[plugin]} scheme="dark" background="black"
            name="Projects" testId={`page-${plugin}`} blocked={!drawn} onEnter={() => {}} onMessage={() => {}} onLoad={() => {}} onFailed={() => {}} />
        </ShellPaneContext.Provider>
      ) : <div data-page-opening="" />}
    </section>
  );
}

const frames = () => act(() => vi.advanceTimersByTimeAsync(32));
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const standing = () => document.querySelector("section[data-pane-id]")?.hasAttribute("data-page-standing") ?? false;
const closed = (id: string) => messages.some((m) => m.type === "close" && m.id === id);

describe("a move to another plugin's view of the family in the same tab", () => {
  it("stands in up to the family's limit, longer than a move to another tab", async () => {
    const view = render(<Tab plugin="x" />);
    await frames();
    view.rerender(<Tab />);
    await act(() => Promise.resolve());
    expect(standing()).toBe(true);
    await wait(STAND_MS + 50);
    expect(standing()).toBe(true);
    await wait(FAMILY_STAND_MS - STAND_MS);
    expect(standing()).toBe(false);
  });

  it("stands in only as long as any page when the pane went to another tab", async () => {
    const view = render(<Tab plugin="x" />);
    await frames();
    showing("t-b");
    view.rerender(<Tab />);
    await act(() => Promise.resolve());
    expect(standing()).toBe(true);
    await wait(STAND_MS + 20);
    expect(standing()).toBe(false);
  });

  it("keeps the document for a move back while the page cache keeps a hidden page, one per tab", async () => {
    const view = render(<Tab plugin="x" />);
    await frames();
    const x = handles.x?.id ?? "";
    view.rerender(<Tab plugin="y" />);
    await frames();
    const y = handles.y?.id ?? "";
    // Past the wait of a document of another tab (2 s), and back, where the page opens a moment
    // after the one before left, as a plugin's view does once its watch has it.
    await wait(5_000);
    expect(closed(x)).toBe(false);
    view.rerender(<Tab />);
    await frames();
    expect(closed(x)).toBe(false);
    view.rerender(<Tab plugin="x" />);
    await frames();
    expect(handles.x?.id).toBe(x);
    expect(closed(y)).toBe(false);
    // A third plugin: the one that waited goes, the one left now waits.
    view.rerender(<Tab plugin="z" />);
    await frames();
    expect(closed(y)).toBe(true);
    expect(closed(x)).toBe(false);
    await wait(pageCachePolicy.keepMs);
    expect(closed(x)).toBe(true);
  });

  it("closes the document that waits when its tab closes", async () => {
    const view = render(<Tab plugin="x" />);
    await frames();
    const x = handles.x?.id ?? "";
    view.rerender(<Tab plugin="y" />);
    await frames();
    expect(closed(x)).toBe(false);
    act(() => { showing("t-b", ["t-b"]); });
    expect(closed(x)).toBe(true);
  });

  it("waits as any document without a family", async () => {
    const view = render(<Tab plugin="x" family="" />);
    await frames();
    const x = handles.x?.id ?? "";
    view.rerender(<Tab plugin="y" family="" />);
    await frames();
    await wait(2_100);
    expect(closed(x)).toBe(true);
  });
});
