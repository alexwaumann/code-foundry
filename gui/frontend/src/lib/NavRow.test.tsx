import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useNav } from "./nav";
import { NavProvider, NavRow } from "./NavRow";
import { RowList } from "./RowList";

/** Three rows of which `mounted` are on screen, as a virtualized list has them. */
function List() {
  const items = ["a", "b", "c"].map((key) => ({ key }));
  const [mounted, setMounted] = useState(["a", "b", "c"]);
  const nav = useNav(items);
  return (
    <NavProvider value={nav.ctx}>
      <div data-testid="list" tabIndex={0} onKeyDown={nav.onKeyDown}>
        {mounted.map((k) => (
          <NavRow key={k} navKey={k}>
            {k}
          </NavRow>
        ))}
      </div>
      {["a", "ab", "abc"].map((set) => (
        <button
          key={set}
          data-testid={`mount-${set}`}
          onClick={() => {
            setMounted(set.split(""));
          }}
        />
      ))}
    </NavProvider>
  );
}

const intoView = vi.fn<(this: Element) => void>();
const scrolled = () => intoView.mock.contexts.map((e) => e.getAttribute("data-nav-key"));
const press = (key: string) => {
  fireEvent.keyDown(screen.getByTestId("list"), { key });
};
const mount = (set: string) => {
  fireEvent.click(screen.getByTestId(`mount-${set}`));
};

describe("NavRow's scroll into view", () => {
  beforeEach(() => {
    intoView.mockClear();
    Element.prototype.scrollIntoView = intoView;
    render(<List />);
  });
  afterEach(cleanup);

  it("a moved cursor brings its row into view", () => {
    press("End");
    expect(scrolled()).toEqual(["c"]);
  });

  it("a move to a row not mounted yet waits for it: End on a virtualized list", () => {
    mount("a");
    press("End");
    expect(scrolled()).toEqual([]);
    mount("abc");
    expect(scrolled()).toEqual(["c"]);
  });

  it("a row that mounts already selected, with no move owed, leaves the list alone", () => {
    press("End");
    intoView.mockClear();
    mount("a");
    mount("abc");
    expect(scrolled()).toEqual([]);
  });

  it("the cursor going nowhere owes nothing", () => {
    press("End");
    press("End");
    intoView.mockClear();
    mount("a");
    press("End");
    mount("abc");
    expect(scrolled()).toEqual([]);
  });
});

/** A list that opens on c, which mounts only once `all` is pressed, as a virtualized list mounts a row far down. */
function Opened() {
  const items = ["a", "b", "c"].map((key) => ({ key }));
  const [rows, setRows] = useState(["a"]);
  const nav = useNav(items, { follow: "c" });
  return (
    <NavProvider value={nav.ctx}>
      <div data-testid="list" tabIndex={0} onKeyDown={nav.onKeyDown}>
        <RowList rows={rows} rowKey={String} rowHeight={20} capped testId="box" render={(k) => <NavRow navKey={k}>{k}</NavRow>} />
      </div>
      <button data-testid="mount-all" onClick={() => { setRows(["a", "b", "c"]); }} />
    </NavProvider>
  );
}

describe("the reader's own scroll", () => {
  beforeEach(() => {
    intoView.mockClear();
    Element.prototype.scrollIntoView = intoView;
    render(<Opened />);
  });
  afterEach(cleanup);

  it("a list opened on a row brings it into view as it mounts", () => {
    mount("all");
    expect(scrolled()).toEqual(["c"]);
  });

  it.each([
    ["the wheel", (box: HTMLElement) => { fireEvent.wheel(box, { deltaY: 40 }); }],
    ["a drag of its bar", (box: HTMLElement) => { fireEvent.pointerDown(box); }],
  ])("by %s, before the row mounts, leaves the list where the reader took it; a move after still reveals", (_name, scroll) => {
    scroll(screen.getByTestId("box"));
    mount("all");
    expect(scrolled()).toEqual([]);
    press("Home");
    expect(scrolled()).toEqual(["a"]);
  });
});
