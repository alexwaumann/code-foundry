// @vitest-environment jsdom
import { useRef } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Citation, CitationBody } from "@/lib/citation";
import { putCitation, useComposeStore } from "@/stores/compose";
import { requestEdit, requestFlash, useCiteStore } from "@/stores/cite";
import { threadDraftKey } from "@/stores/threadActions";
import { CiteLayer } from "./CiteLayer";
import { revealQuote } from "./reveal";

// Revealing a quote needs the timeline and the thread's log: the test says where it is found.
vi.mock("./reveal", () => ({
  revealQuote: vi.fn(),
  frame: () => Promise.resolve(),
  dockTop: () => 1000,
  paneBox: () => DOMRect.fromRect({ x: 0, y: 0, width: 800, height: 1000 }),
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
  useCiteStore.setState({ editing: null, flash: null });
  useComposeStore.setState({ drafts: {} });
});

const TEXT = "Fold the head sha in. Touch it.";

/** A thread body: its timeline with one answer, and the body's cite layer. */
function Body({ threadId }: { threadId: string }) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div ref={ref} data-testid={`body-${threadId}`}>
      <div data-testid="thread-timeline">
        <div data-cite-item="i1">
          <p>{TEXT}</p>
        </div>
      </div>
      <CiteLayer threadId={threadId} paneRef={ref} />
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
