import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VirtualList } from "./VirtualList";
import type { FindItems } from "./view";

const find = vi.hoisted(() => {
  const now = new Map<Element, unknown>();
  Object.assign(window, { cfView: { onFind: (box: Element, items: unknown) => { now.set(box, items); return () => now.delete(box); } } });
  return now;
});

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

  it("gives the app's find all rows of a list that says their text, at any length", () => {
    vi.stubGlobal("innerHeight", 500);
    const to = vi.fn();
    vi.stubGlobal("scrollTo", to);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(50);
    const rows = (items: string[], getText?: (key: string, index: number) => string) => <VirtualList label="Recent" items={items} estimateSize={50} {...(getText && { getText })} renderItem={(key) => key} />;
    const ui = render(rows(ids));
    expect(find.size).toBe(0);
    ui.rerender(rows(ids, (key, i) => `${key}/${String(i)}`));
    const items = () => find.get(screen.getByRole("list")) as FindItems;
    expect(items().texts()).toHaveLength(10000);
    expect(items().texts()[7000]).toBe("row-7000/7000");
    expect(items().element(1)?.textContent).toBe("row-1");
    expect(items().element(7000)).toBeNull();
    act(() => { items().reveal(7000); });
    expect(to).toHaveBeenCalled();
    ui.rerender(rows(ids.slice(0, 2), (key) => key));
    expect(items().texts()).toEqual(["row-0", "row-1"]);
    expect(items().element(1)?.textContent).toBe("row-1");
    ui.unmount();
    expect(find.size).toBe(0);
  });
});
