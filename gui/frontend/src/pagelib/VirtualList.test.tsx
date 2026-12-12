import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VirtualList } from "./VirtualList";

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("VirtualList", () => {
  const ids = Array.from({ length: 10000 }, (_, i) => "row-" + String(i));
  const list = (items: string[]) => <VirtualList label="Recent" items={items} estimateSize={50}
    renderItem={(key) => <button>{key}</button>} />;
  function scroll(y: number) {
    vi.stubGlobal("scrollY", y);
    fireEvent.scroll(window);
  }

  it("measures wrapped rows and accounts for content above the list", () => {
    vi.stubGlobal("innerHeight", 500);
    vi.stubGlobal("scrollTo", vi.fn());
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 120, 300, 5000));
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
      return this.dataset.index === "0" ? 90 : 50;
    });
    render(list(ids.slice(0, 100)));
    expect(screen.getByRole("list").style.height).toBe("5040px");
    expect(screen.getByText("row-1").closest("li")?.style.top).toBe("90px");
    scroll(3230);
    expect(screen.getByText("row-61").closest("li")?.style.top).toBe("3090px");
  });

  it("mounts an offscreen keyboard target without losing the focused row", () => {
    vi.stubGlobal("innerHeight", 500);
    vi.stubGlobal("scrollTo", vi.fn());
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(50);
    const ui = render(list(ids));
    const first = screen.getByText("row-0");
    act(() => { first.focus(); });
    expect(screen.queryByText("row-9999")).toBeNull();
    ui.rerender(<VirtualList items={ids} label="Recent" activeItem="row-9999" renderItem={id => <button>{id}</button>} />);
    expect(document.activeElement).toBe(first);
    expect(screen.getByText("row-9999")).toBeTruthy();
    expect(screen.getByRole("list").childElementCount).toBeLessThan(25);
  });

  it("bounds mounted rows, preserves focus across a large jump and follows keys on reorder", () => {
    vi.stubGlobal("innerHeight", 500);
    vi.stubGlobal("scrollTo", vi.fn());
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(50);
    const ui = render(list(ids));
    const ul = screen.getByRole("list", { name: "Recent" });
    expect(ul.style.height).toBe("500000px");
    expect(ul.childElementCount).toBeLessThan(25);
    const first = screen.getByText("row-0");
    act(() => { first.focus(); });
    scroll(499500);
    expect(document.activeElement).toBe(first);
    expect(ul.childElementCount).toBeLessThan(25);
    const last = screen.getByText("row-9999");
    expect(last.closest("li")?.getAttribute("aria-posinset")).toBe("10000");
    expect(last.closest("li")?.getAttribute("aria-setsize")).toBe("10000");
    act(() => { last.focus(); });
    expect(first.isConnected).toBe(false);
    ui.rerender(list([...ids].reverse()));
    expect(document.activeElement).toBe(last);
    expect(last.closest("li")?.getAttribute("aria-posinset")).toBe("1");
    expect(screen.getByText("row-0")).toBeTruthy();
    ui.rerender(list(ids.slice(0, 3)));
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByRole("list").style.height).toBe("");
  });
});
