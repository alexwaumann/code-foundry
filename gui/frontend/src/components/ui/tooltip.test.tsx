import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Fragment } from "react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { tooltipText } from "@/test/tooltip";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./dropdown-menu";
import { Tip } from "./tooltip";

afterEach(cleanup);

/** Fakes the trigger's layout: jsdom has none, so nothing overflows unless told. */
function overflow(el: HTMLElement, cut: boolean) {
  layout(el, { clip: true, scrollWidth: cut ? 180 : 100 });
}

/**
 * Fakes an element's box: 100 x 18 px, its content `scrollWidth` x `scrollHeight` (default
 * the box), clipped (overflow hidden, like truncate) or not.
 */
function layout(el: HTMLElement, { clip, scrollWidth = 100, scrollHeight = 18 }: { clip: boolean; scrollWidth?: number; scrollHeight?: number }) {
  Object.defineProperty(el, "clientWidth", { configurable: true, value: 100 });
  Object.defineProperty(el, "clientHeight", { configurable: true, value: 18 });
  Object.defineProperty(el, "scrollWidth", { configurable: true, value: scrollWidth });
  Object.defineProperty(el, "scrollHeight", { configurable: true, value: scrollHeight });
  el.style.overflowX = clip ? "hidden" : "visible";
  el.style.overflowY = clip ? "hidden" : "visible";
}

describe("Tip", () => {
  it.each([
    ["a label opens on keyboard focus", "Close tab", "Close tab"],
    ["no label never opens", null, null],
    ["an empty label never opens", "", null],
  ])("%s", (_name, label, want) => {
    render(
      <Tip label={label}>
        <button type="button">x</button>
      </Tip>,
    );
    expect(tooltipText(screen.getByRole("button"))).toBe(want);
  });

  it("goes into the element in full screen, over which nothing else shows, and not into a frame", () => {
    const fullscreen = (el: Element | null) => { Object.defineProperty(document, "fullscreenElement", { configurable: true, value: el }); };
    onTestFinished(() => { fullscreen(null); });
    const ui = render(<div data-testid="player"><Tip label="Exit full screen"><button type="button">x</button></Tip></div>);
    const player = ui.getByTestId("player");
    fullscreen(player);
    expect(tooltipText(screen.getByRole("button"))).toBe("Exit full screen");
    expect(player.contains(screen.getByRole("tooltip"))).toBe(true);
    cleanup();

    // The shell's, while a page's frame is in full screen: the frame draws its own document only.
    const frame = document.body.appendChild(document.createElement("iframe"));
    onTestFinished(() => { frame.remove(); });
    fullscreen(frame);
    render(<Tip label="Close tab"><button type="button">x</button></Tip>);
    expect(tooltipText(screen.getByRole("button"))).toBe("Close tab");
    expect(frame.contains(screen.getByRole("tooltip"))).toBe(false);
  });

  it("works without a provider, as in a plugin's page", () => {
    render(<Tip label="Close tab"><button type="button">x</button></Tip>, { wrapper: Fragment });
    expect(tooltipText(screen.getByRole("button"))).toBe("Close tab");
  });

  it("shares the provider there is, so that the next one opens at once", () => {
    vi.useFakeTimers();
    try {
      const ui = render(<>{["one", "two"].map((name) => <Tip key={name} label={`Tip ${name}`} data-testid={name}><button type="button">{name}</button></Tip>)}</>);
      const hover = (name: string) => { fireEvent.pointerMove(screen.getByRole("button", { name }), { pointerType: "mouse" }); };
      hover("one");
      expect(ui.queryByTestId("one")).toBeNull();
      act(() => { vi.advanceTimersByTime(500); });
      expect(ui.getByTestId("one")).toBeTruthy();
      hover("two");
      expect(ui.getByTestId("two")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps line breaks and adds no title attribute", () => {
    render(
      <Tip label={"abc123\nAlex <alex@example.com>"} data-testid="tip">
        <button type="button">x</button>
      </Tip>,
    );
    const b = screen.getByRole("button");
    expect(tooltipText(b)).toBe("abc123\nAlex <alex@example.com>");
    expect(b.getAttribute("title")).toBeNull();
    expect(screen.getByTestId("tip").className).toContain("whitespace-pre-line");
  });

  it("focus handed back without a navigation key (a closing menu, a dialog's first button) does not open it", () => {
    render(
      <Tip label="More actions">
        <button type="button">x</button>
      </Tip>,
    );
    const b = screen.getByRole("button");
    fireEvent.keyDown(document, { key: "Enter" });
    act(() => {
      b.focus();
    });
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("a press keeps it shut until the pointer leaves (a delayed open would cover the menu the press opened)", () => {
    render(
      <Tip label="More actions">
        <button type="button">x</button>
      </Tip>,
    );
    const b = screen.getByRole("button");
    fireEvent.pointerDown(b);
    fireEvent.pointerUp(document);
    expect(tooltipText(b)).toBeNull();
    act(() => {
      b.blur();
    });
    fireEvent.pointerLeave(b);
    expect(tooltipText(b)).toBe("More actions");
  });

  it.each([
    ["cut short: opens", true, "a-very-long-name"],
    ["fits: stays closed (it would repeat the text)", false, null],
  ])("whenTruncated, %s", (_name, cut, want) => {
    render(
      <Tip label="a-very-long-name" whenTruncated>
        <button type="button" className="truncate">
          a-very-long-name
        </button>
      </Tip>,
    );
    const b = screen.getByRole("button");
    overflow(b, cut);
    expect(tooltipText(b)).toBe(want);
  });

  it("whenTruncated looks inside the trigger too (a truncated or sr-only child)", () => {
    render(
      <Tip label="main ← feat/long-branch" whenTruncated>
        <button type="button">
          <span data-testid="inner">feat/long-branch</span>
        </button>
      </Tip>,
    );
    overflow(screen.getByTestId("inner"), true);
    expect(tooltipText(screen.getByRole("button"))).toBe("main ← feat/long-branch");
  });

  it.each<[string, { clip: boolean; scrollWidth?: number; scrollHeight?: number }, string | null]>([
    // The live app at 110% zoom: a value that fits reads a pixel over its box both ways.
    ["fits under a page zoom (a pixel over both ways): stays closed", { clip: true, scrollWidth: 101, scrollHeight: 19 }, null],
    ["cut by more than the zoom's pixel: opens", { clip: true, scrollWidth: 102 }, "a-very-long-name"],
    ["a clamped second line (taller than its box): opens", { clip: true, scrollHeight: 36 }, "a-very-long-name"],
    ["overflows without clipping (all of it shows): stays closed", { clip: false, scrollWidth: 180, scrollHeight: 36 }, null],
  ])("whenTruncated, %s", (_name, box, want) => {
    render(
      <Tip label="a-very-long-name" whenTruncated>
        <button type="button" className="truncate">
          a-very-long-name
        </button>
      </Tip>,
    );
    const b = screen.getByRole("button");
    layout(b, box);
    expect(tooltipText(b)).toBe(want);
  });

  it.each([
    ["maxLines clamps the label to that many lines", 5, "5"],
    ["no maxLines: unlimited, no clamp", undefined, null],
  ])("%s", (_name, maxLines, want) => {
    render(
      <Tip label={"a long report\nwith many lines"} maxLines={maxLines} data-testid="tip">
        <button type="button">x</button>
      </Tip>,
    );
    expect(tooltipText(screen.getByRole("button"))).toBe("a long report\nwith many lines");
    const clamp = screen.queryByTestId("tip-clamp");
    expect(clamp?.style.getPropertyValue("--tip-lines") ?? null).toBe(want);
    if (want) expect(clamp?.className).toContain("line-clamp-(--tip-lines)");
  });

  it.each([
    ["delay 0 opens on hover at once (the prompt rail)", 0, true],
    ["no delay: the provider's 500 ms", undefined, false],
  ])("%s", (_name, delay, atOnce) => {
    vi.useFakeTimers();
    try {
      render(
        <Tip label="Prompt text" delay={delay}>
          <button type="button">x</button>
        </Tip>,
      );
      const b = screen.getByRole("button");
      fireEvent.pointerMove(b, { pointerType: "mouse" });
      // Radix opens from a timer even at 0 ms: flush that, nothing more.
      act(() => {
        vi.advanceTimersByTime(0);
      });
      expect(screen.queryByRole("tooltip") !== null).toBe(atOnce);
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(screen.queryByRole("tooltip")).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  // It used to be sent a second time once the tooltip had gone: a permission's deny reason took
  // the first Escape, and the second put the keyboard in the composer, which got the next digit.
  it.each([
    ["open under the pointer", false],
    ["closed, still fading out", true],
  ])("Escape reaches the focused element once, as pressed, with a tooltip %s", async (_name, fading) => {
    // jsdom runs no animations: with a name for the closed one's, Radix keeps it until it ends.
    const computed = window.getComputedStyle.bind(window);
    const styles = vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => new Proxy(computed(el, pseudo), {
      get: (style, key) => {
        if (key === "animationName") return (el as HTMLElement).dataset.state === "closed" ? "leaving" : "none";
        const value: unknown = Reflect.get(style, key, style);
        return typeof value === "function" ? value.bind(style) as unknown : value;
      },
    }));
    try {
      const keys: boolean[] = [];
      render(
        <>
          <Tip label="Attach files" delay={0} data-testid="tip"><button type="button">x</button></Tip>
          <input onKeyDown={(e) => { keys.push(e.defaultPrevented); }} />
        </>,
      );
      const button = screen.getByRole("button");
      fireEvent.pointerMove(button, { pointerType: "mouse" });
      await screen.findByTestId("tip");
      act(() => { screen.getByRole("textbox").focus(); });
      if (fading) fireEvent.pointerLeave(button);
      expect(screen.getByTestId("tip").dataset.state).toBe(fading ? "closed" : "delayed-open");
      fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
      expect(screen.queryByTestId("tip")).toBeNull();
      // The frames in which it was sent again.
      await act(async () => { for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame); });
      expect(keys).toEqual([false]);
      // Shut until the pointer comes back.
      fireEvent.pointerLeave(button);
      fireEvent.pointerMove(button, { pointerType: "mouse" });
      expect(await screen.findByTestId("tip")).toBeTruthy();
    } finally {
      styles.mockRestore();
    }
  });

  it("the same Escape closes the menu under an open tooltip", async () => {
    render(
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger>Menu</DropdownMenuTrigger>
        <DropdownMenuContent>
          <Tip label="Runs make check" delay={0} data-testid="tip"><DropdownMenuItem>Check</DropdownMenuItem></Tip>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    const item = await screen.findByRole("menuitem");
    fireEvent.keyDown(screen.getByRole("menu"), { key: "ArrowDown" });
    await screen.findByTestId("tip");
    fireEvent.keyDown(item, { key: "Escape" });
    expect(screen.queryByTestId("tip")).toBeNull();
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
