// @vitest-environment jsdom
import { useRef } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Citation, CitationBody } from "@/lib/citation";
import { emberFocusDraftKey, threadDraftKey, type EmberFocusTarget } from "@/lib/threadDraft";
import { putCitation, useComposeStore } from "@/stores/compose";
import { openComment, requestEdit, requestFlash, useCiteStore, type OpenComment } from "@/stores/cite";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { CiteLayer } from "./CiteLayer";
import { revealQuote } from "./reveal";

// Revealing a quote needs the timeline and the thread's log: the test says where it is found.
// The limits the comment popover rests between (and the edge an unmounted row is past) too.
const geo = vi.hoisted(() => ({ top: 8, bottom: 992, edge: undefined as "top" | "bottom" | undefined }));
vi.mock("./reveal", () => ({
  revealQuote: vi.fn(),
  frame: () => Promise.resolve(),
  dockTop: () => 1000,
  paneBox: () => DOMRect.fromRect({ x: 0, y: 0, width: 800, height: 1000 }),
  restTop: () => geo.top,
  restBottom: () => geo.bottom,
  quoteEdge: () => geo.edge,
}));
const reveal = vi.mocked(revealQuote);

/** The registry's highlights by name (jsdom has no Custom Highlight API): each its ranges. */
let highlights: Map<string, { ranges: Range[] }>;

beforeEach(() => {
  highlights = new Map();
  vi.stubGlobal(
    "Highlight",
    class {
      ranges: Range[];
      constructor(...r: Range[]) {
        this.ranges = r;
      }
    },
  );
  vi.stubGlobal("CSS", { ...globalThis.CSS, highlights });
  // jsdom lays nothing out (a Range has no boxes): every span has one line box, in view.
  const line = () => DOMRect.fromRect({ x: 20, y: 100, width: 60, height: 16 });
  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: () => [line()] });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", { configurable: true, value: line });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Range.prototype, "getClientRects");
  Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
  useCiteStore.setState({ editing: {}, comments: {}, texts: {}, flash: null });
  useComposeStore.setState({ drafts: {} });
  Object.assign(geo, { top: 8, bottom: 992, edge: undefined });
});

const TEXT = "Fold the head sha in. Touch it.";

/** A thread body: its timeline with one answer, and the body's cite layer. */
function Body({ threadId, emberFocus }: { threadId: string; emberFocus?: EmberFocusTarget }) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div ref={ref} data-testid={`body-${threadId}`}>
      <div data-testid="thread-timeline">
        <div data-cite-item="i1">
          <p>{TEXT}</p>
        </div>
      </div>
      <CiteLayer threadId={threadId} paneRef={ref} emberFocus={emberFocus} />
    </div>
  );
}

function cite(threadId: string, id: string, text: string): Citation {
  const start = TEXT.indexOf(text);
  return { id, threadId, itemId: "i1", text, comment: "", start, end: start + text.length, prefix: "", suffix: "" };
}

const at = (c: CitationBody) => ({ start: c.start, end: c.end });
const marked = () => (highlights.get("cf-cite-mark")?.ranges ?? []).map((r) => r.toString());

/** Lets the layer's reveal promises and their frames settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await act(() => Promise.resolve());
}

describe("CiteLayer: a mark does not outlive what painted it", () => {
  it("two panes' layers: one unmounting leaves the other's held mark painted", async () => {
    const c = cite("t1", "c1", "head sha");
    reveal.mockResolvedValue(at(c));
    const { rerender } = render(
      <>
        <Body threadId="t1" />
        <Body threadId="t2" />
      </>,
    );
    act(() => {
      requestFlash("t1", c, { hold: true });
    });
    await waitFor(() => {
      expect(marked()).toEqual(["head sha"]);
    });
    rerender(<Body threadId="t1" />);
    expect(screen.queryByTestId("body-t2")).toBeNull();
    expect(marked()).toEqual(["head sha"]);
  });

  it("two panes' layers: both flashes show, each ends its own", async () => {
    const a = cite("t1", "c1", "head sha");
    const b = cite("t2", "c2", "Touch it");
    reveal.mockImplementation((threadId) => Promise.resolve(at(threadId === "t1" ? a : b)));
    render(
      <>
        <Body threadId="t1" />
        <Body threadId="t2" />
      </>,
    );
    act(() => {
      requestFlash("t1", a, { hold: true });
    });
    await waitFor(() => {
      expect(marked()).toEqual(["head sha"]);
    });
    act(() => {
      requestFlash("t2", b);
    });
    await waitFor(() => {
      expect(marked()).toEqual(["head sha", "Touch it"]);
    });
  });

  it("Go to source again, the second quote not found: the first run's mark goes", async () => {
    const first = cite("t1", "c1", "head sha");
    render(<Body threadId="t1" />);
    reveal.mockResolvedValueOnce(at(first));
    act(() => {
      requestFlash("t1", first);
    });
    await waitFor(() => {
      expect(marked()).toEqual(["head sha"]);
    });
    reveal.mockResolvedValueOnce(null);
    act(() => {
      requestFlash("t1", cite("t1", "c2", "Touch it"));
    });
    await settle();
    expect(reveal).toHaveBeenCalledTimes(2);
    expect(marked()).toEqual([]);
  });

  it("a Go to source mark's timer ends it even while the Cite button is up", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const c = cite("t1", "c1", "head sha");
      render(<Body threadId="t1" />);
      reveal.mockResolvedValueOnce(at(c));
      act(() => {
        requestFlash("t1", c);
      });
      await settle();
      expect(marked()).toEqual(["head sha"]);
      // The user selects text in the answer before the flash ends: the Cite button opens.
      const text = screen.getByText(TEXT).firstChild as Text;
      act(() => {
        window.getSelection()?.setBaseAndExtent(text, 0, text, 4);
        document.dispatchEvent(new MouseEvent("mouseup", { button: 0, clientX: 30, bubbles: true }));
        vi.advanceTimersByTime(0);
      });
      expect(screen.getByTestId("cite-button")).toBeTruthy();
      act(() => {
        vi.advanceTimersByTime(1600);
      });
      expect(marked()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("editing a chip whose quote is not in the thread: the chip before's mark goes", async () => {
    const key = threadDraftKey("t1");
    const one = cite("t1", "c1", "head sha");
    const two = cite("t1", "c2", "gone from the thread");
    putCitation(key, one);
    putCitation(key, two);
    reveal.mockImplementation((_t, _p, c) => Promise.resolve(c.text === one.text ? at(one) : null));
    render(<Body threadId="t1" />);
    act(() => {
      requestEdit(key, "c1");
    });
    await waitFor(() => {
      expect(marked()).toEqual(["head sha"]);
    });
    act(() => {
      requestEdit(key, "c2");
    });
    await settle();
    expect(screen.getByTestId("cite-popover")).toBeTruthy();
    expect(marked()).toEqual([]);
  });
});

/** A new quote's comment open in thread t1, over "head sha". */
function openNew(text = "", draftKey = threadDraftKey("t1")): void {
  const start = TEXT.indexOf("head sha");
  const c: OpenComment = { anchor: { itemId: "i1", start, end: start + 8, x: 30 }, body: { threadId: "t1", itemId: "i1", text: "head sha", comment: "", start, end: start + 8, prefix: "", suffix: "" }, editId: null, tint: "cf-cite-held" };
  act(() => {
    openComment(draftKey, c, text);
  });
}

const field = () => screen.getByTestId<HTMLTextAreaElement>("cite-comment");

describe("CiteLayer: the comment popover stays open", () => {
  it("switching between Ember Focus and the main draft keeps each comment with its own prompt", () => {
    const focus = { threadId: "t1", id: "u1", title: "Review" };
    const key = emberFocusDraftKey("t1", focus.id);
    openNew("main");
    openNew("focused", key);
    const { rerender } = render(<Body key={key} threadId="t1" emberFocus={focus} />);
    expect(field().value).toBe("focused");
    fireEvent.change(field(), { target: { value: "still editing" } });
    rerender(<Body key="main" threadId="t1" />);
    expect(field().value).toBe("main");
    rerender(<Body key={key} threadId="t1" emberFocus={focus} />);
    expect(field().value).toBe("still editing");
  });

  it("a pointer down or focus elsewhere leaves it open with its text", async () => {
    render(
      <>
        <Body threadId="t1" />
        <input data-testid="elsewhere" />
      </>,
    );
    openNew();
    await waitFor(() => {
      expect(document.activeElement).toBe(field());
    });
    fireEvent.change(field(), { target: { value: "Is it on main?" } });
    const elsewhere = screen.getByTestId("elsewhere");
    fireEvent.pointerDown(elsewhere);
    fireEvent.mouseDown(elsewhere);
    act(() => {
      elsewhere.focus();
    });
    fireEvent.mouseUp(elsewhere);
    fireEvent.click(elsewhere);
    await settle();
    expect(screen.getByTestId("cite-popover")).toBeTruthy();
    expect(field().value).toBe("Is it on main?");
  });

  it("Escape in it cancels; Escape elsewhere is not its own (left as it was, not prevented)", async () => {
    render(
      <>
        <Body threadId="t1" />
        <input data-testid="elsewhere" />
      </>,
    );
    openNew("typed");
    await screen.findByTestId("cite-popover");
    const outside = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    act(() => {
      screen.getByTestId("elsewhere").dispatchEvent(outside);
    });
    expect(outside.defaultPrevented).toBe(false);
    expect(screen.getByTestId("cite-popover")).toBeTruthy();
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(screen.queryByTestId("cite-popover")).toBeNull();
    expect(useCiteStore.getState().comments).toEqual({});
  });

  // A composer chip's tooltip, shut by the click that opened the popover, stays a dismiss
  // layer on the document until its fade-out ends; it must not take the Escape typed in the field.
  it("Escape in it cancels while a tooltip opened before it is still up", async () => {
    render(
      <>
        <Tooltip open>
          <TooltipTrigger>chip</TooltipTrigger>
          <TooltipContent>the quote</TooltipContent>
        </Tooltip>
        <Body threadId="t1" />
      </>,
    );
    await screen.findAllByText("the quote");
    openNew("typed");
    await screen.findByTestId("cite-popover");
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(screen.queryByTestId("cite-popover")).toBeNull();
    expect(useCiteStore.getState().comments).toEqual({});
  });

  it("the layer mounting again (the tab shown again) shows it with its text and paints the quote", async () => {
    const { rerender } = render(<Body threadId="t1" />);
    openNew();
    fireEvent.change(await screen.findByTestId("cite-comment"), { target: { value: "half a thought" } });
    rerender(<div />);
    expect(screen.queryByTestId("cite-popover")).toBeNull();
    rerender(<Body threadId="t1" />);
    expect(field().value).toBe("half a thought");
    await waitFor(() => {
      expect((highlights.get("cf-cite-held")?.ranges ?? []).map((r) => r.toString())).toEqual(["head sha"]);
    });
  });

  it("while it is open, a selection in the thread shows no Cite button and leaves it as it was", async () => {
    render(<Body threadId="t1" />);
    openNew("kept");
    await screen.findByTestId("cite-popover");
    const text = screen.getByText(TEXT).firstChild as Text;
    act(() => {
      window.getSelection()?.setBaseAndExtent(text, 0, text, 4);
      document.dispatchEvent(new MouseEvent("mouseup", { button: 0, clientX: 30, bubbles: true }));
    });
    await act(() => new Promise((r) => setTimeout(r, 10)));
    expect(screen.queryByTestId("cite-button")).toBeNull();
    expect(field().value).toBe("kept");
    expect(useCiteStore.getState().comments[threadDraftKey("t1")]?.body.text).toBe("head sha");
  });

  it("a click on a chip of the thread saves the open comment first, then edits the chip", async () => {
    const key = threadDraftKey("t1");
    const c = cite("t1", "c1", "Touch it");
    putCitation(key, c);
    reveal.mockResolvedValue(at(c));
    render(<Body threadId="t1" />);
    openNew("Check this");
    await screen.findByTestId("cite-popover");
    const { editChip } = await import("@/stores/citeComment");
    act(() => {
      editChip(key, "c1");
    });
    await waitFor(() => {
      expect(screen.getByTestId("cite-popover").hasAttribute("data-editing")).toBe(true);
    });
    expect(Object.values(useComposeStore.getState().drafts[key]?.citations ?? {}).map((x) => x.comment)).toEqual(["", "Check this"]);
  });
});

describe("CiteLayer: resting at an edge", () => {
  it("at its quote: no quote line", async () => {
    render(<Body threadId="t1" />);
    openNew();
    await waitFor(() => {
      expect(screen.getByTestId("cite-popover").hasAttribute("data-hidden")).toBe(false);
    });
    expect(screen.queryByTestId("cite-pinned-quote")).toBeNull();
  });

  it.each([
    ["the quote above the top limit: pinned at the top, the arrow up", { top: 200 }, "top", "up"],
    ["the quote below the bottom limit: pinned at the bottom, the arrow down", { bottom: 100 }, "bottom", "down"],
    ["its row not mounted, past the top", { edge: "top" as const }, "top", "up"],
  ])("%s", async (_name, limits, pin, dir) => {
    if ("edge" in limits) {
      // No line boxes: the row is not drawn.
      Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: () => [] });
    }
    Object.assign(geo, limits);
    render(<Body threadId="t1" />);
    openNew("typed");
    const line = await screen.findByTestId("cite-pinned-quote");
    expect(screen.getByTestId("cite-popover").getAttribute("data-pinned")).toBe(pin);
    expect(screen.getByTestId("cite-pinned-arrow").getAttribute("data-dir")).toBe(dir);
    expect(line.textContent).toBe("head sha");
    expect(line.getAttribute("aria-label")).toBe("Scroll to the quote: head sha");
    // The same field, its text kept.
    expect(field().value).toBe("typed");
  });

  it("the quote line brings the quote back; back at it, the line goes and the field keeps its text and keyboard", async () => {
    geo.top = 200;
    render(<Body threadId="t1" />);
    openNew("typed");
    const before = await screen.findByTestId("cite-comment");
    reveal.mockImplementation(() => {
      geo.top = 8;
      return Promise.resolve({ start: TEXT.indexOf("head sha"), end: TEXT.indexOf("head sha") + 8 });
    });
    fireEvent.click(await screen.findByTestId("cite-pinned-quote"));
    expect(reveal).toHaveBeenCalledWith("t1", expect.anything(), expect.objectContaining({ itemId: "i1", text: "head sha", start: TEXT.indexOf("head sha") }));
    await waitFor(() => {
      expect(screen.queryByTestId("cite-pinned-quote")).toBeNull();
    });
    expect(field()).toBe(before);
    expect(field().value).toBe("typed");
    expect(document.activeElement).toBe(field());
  });
});
