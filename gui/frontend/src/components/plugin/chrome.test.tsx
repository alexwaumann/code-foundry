/**
 * The view's toolbar and footer, and the container node (docs/notes/plugins-layout-3-chrome.md):
 * the strips' frame and row, a form in a strip (one row, drafts and busy as in the body),
 * the container's widths, and where fill nodes end now that the body scrolls between the
 * strips. jsdom has no layout: a fake geometry gives the panel and the surface's scroll
 * area a height, as layout.test.tsx does.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActRequestView, ViewNode } from "@/api/plugin";
import { emptyContext } from "@/stores/context";
import { draftKeyOf, emptyEntry, usePluginSurfacesStore } from "@/stores/pluginSurfaces";
import { ViewContext, type ViewCtx } from "./context";
import { FILL_BOTTOM } from "./height";
import { NodeList } from "./NodeList";
import { SurfaceFrame } from "./SurfaceFrame";

const acts = vi.hoisted(() => ({ calls: [] as ActRequestView[], resolve: [] as (() => void)[] }));
vi.mock("@/api/plugin", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/plugin")>()),
  actOnSurface: vi.fn((req: ActRequestView) => {
    acts.calls.push(req);
    return new Promise<number>((resolve) => {
      acts.resolve.push(() => {
        resolve(2);
      });
    });
  }),
}));

const INSTANCE = "hello/demo/thread:s-1";
const ctx: ViewCtx = { watchKey: "w", instance: INSTANCE, viewTab: "layout", uiContext: emptyContext, inert: false };

/** Each fake element's box by data-testid or data-key: top (page coordinates) and height. */
let boxes: Record<string, { top: number; height: number }> = {};
let observers: (() => void)[] = [];

function boxOf(el: Element): { top: number; height: number } | undefined {
  const id = el.getAttribute("data-testid");
  if (id === "plugin-scroll") return boxes.body;
  if (el.hasAttribute("data-scroll-root")) return boxes.panel;
  const key = el.getAttribute("data-key");
  return key === null ? undefined : boxes[key];
}

beforeEach(() => {
  boxes = {};
  observers = [];
  acts.calls = [];
  acts.resolve = [];
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const b = boxOf(this) ?? { top: 0, height: 0 };
    return { top: b.top, bottom: b.top + b.height, left: 0, right: 360, width: 360, height: b.height, x: 0, y: b.top, toJSON: () => ({}) };
  });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
    return boxOf(this)?.height ?? 0;
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      private readonly cb: () => void;
      constructor(cb: () => void) {
        this.cb = cb;
      }
      observe(): void {
        observers.push(this.cb);
      }
      unobserve(): void {}
      disconnect(): void {
        observers = observers.filter((o) => o !== this.cb);
      }
    },
  );
  usePluginSurfacesStore.setState({ watches: { w: { ...emptyEntry({ plugin: "hello", surface: "demo" }), instance: INSTANCE, version: 1, phase: "live" } } });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  usePluginSurfacesStore.setState({ watches: {}, drafts: {}, resetTokens: {}, collapsed: {}, pending: {}, submitted: {}, details: {}, choices: {} });
});

/** A surface's frame inside the panel's (scrolling) body, as PluginSurface draws it. */
function inPanel(frame: { toolbar?: ViewNode[]; footer?: ViewNode[]; stale?: boolean }, body: ReactNode = null) {
  return render(
    <ViewContext.Provider value={ctx}>
      <div data-scroll-root data-testid="panel-body">
        <SurfaceFrame top={<header data-testid="top">Header</header>} toolbar={frame.toolbar ?? []} footer={frame.footer ?? []} stale={frame.stale ?? false}>
          {body}
        </SurfaceFrame>
      </div>
    </ViewContext.Provider>,
  );
}

const text = (key: string): ViewNode => ({ key, text: { content: key } });
const search = (key = "q", extra: Partial<NonNullable<ViewNode["form"]>> = {}): ViewNode => ({
  key,
  form: {
    fields: [
      { key: `${key}-f`, name: "q", label: "Filter runs", description: "Matches titles", input: { placeholder: "Filter runs" } },
      { key: `${key}-mine`, name: "mine", label: "Mine", toggle: { value: false } },
    ],
    submit: { key: `${key}-go`, label: "Filter", icon: "search", iconOnly: true, action: { event: "filter" } },
    ...extra,
  },
});

describe("the strips' row", () => {
  it("keeps a footer form's drafts per instance and view tab, and locks it while submitting and while busy", async () => {
    inPanel({ footer: [search()] });
    const input = screen.getByTestId<HTMLInputElement>("plugin-input");
    fireEvent.change(input, { target: { value: "fix" } });
    const dk = draftKeyOf(INSTANCE, "layout", "q");
    expect(usePluginSurfacesStore.getState().drafts[dk]).toEqual({ q: "fix" });
    // Enter submits through the plugin, with the draft's values; the form locks until the act returns.
    fireEvent.keyDown(input, { key: "Enter" });
    await act(async () => {
      await Promise.resolve();
    });
    expect(acts.calls).toHaveLength(1);
    expect(acts.calls[0]).toMatchObject({ instance: INSTANCE, version: 1, key: "q-go", values: { q: "fix", mine: false } });
    expect(screen.getByTestId("plugin-form").getAttribute("aria-busy")).toBe("true");
    expect(input.disabled).toBe(true);
    await act(async () => {
      acts.resolve[0]?.();
      await Promise.resolve();
    });
    expect(input.disabled).toBe(false);
    // The draft stays until a newer view settles the submit (stores/pluginSurfaces settleSubmits).
    expect(usePluginSurfacesStore.getState().drafts[dk]).toEqual({ q: "fix" });
    expect(usePluginSurfacesStore.getState().submitted[dk]).toBe(1);
    cleanup();
    inPanel({ footer: [search("q", { busy: true })] });
    expect(screen.getByTestId<HTMLInputElement>("plugin-input").disabled).toBe(true);
    expect(screen.getByTestId<HTMLInputElement>("plugin-input").value).toBe("fix");
  });
});

describe("fill between the strips", () => {
  it("fills the body's scroll area, which ends at the footer, not the panel", () => {
    // The panel's body is 900 px; the header, tabs and toolbar take 140 and the footer 48,
    // so the surface's scroll area is 712 px.
    boxes.panel = { top: 0, height: 900 };
    boxes.body = { top: 140, height: 712 };
    boxes.p = { top: 140 + 60, height: 0 };
    inPanel({ toolbar: [text("t")], footer: [text("f")] }, <NodeList nodes={[text("above"), { key: "p", pane: { height: "fill", children: [] } }]} />);
    const pane = document.querySelector<HTMLElement>('[data-key="p"]');
    expect(pane?.style.height).toBe(`${String(712 - 60 - FILL_BOTTOM)}px`);
    // Without strips the scroll area is the panel's height less the header.
    boxes.body = { top: 92, height: 808 };
    boxes.p = { top: 92 + 60, height: 0 };
    act(() => {
      for (const o of [...observers]) o();
    });
    expect(pane?.style.height).toBe(`${String(808 - 60 - FILL_BOTTOM)}px`);
  });
});
