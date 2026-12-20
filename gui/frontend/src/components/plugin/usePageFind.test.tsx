import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandView } from "@/api/command";
import type { PageHandle } from "@/components/files/NativePage";
import { useCommandsStore } from "@/stores/commands";
import { canSearchPage, openPageFind, presentPageFind, usePageFindStore } from "@/stores/pageFind";
import { useUiStore } from "@/stores/ui";
import { usePageFind } from "./usePageFind";

vi.mock("@/api/layout", async (orig) => (await import("@/test/fakeLayout")).fakeLayoutApi(await orig()));
vi.mock("@/components/files/frameInput", async (orig) => ({ ...(await orig<typeof import("@/components/files/frameInput")>()), focusOwnPane: vi.fn() }));

/** The bar over a page and what the two say to each other, with the page in the test's hands. */
const command = (name: string, ...keybindings: string[]): CommandView => ({ name, title: name, description: "", category: "View", args: [], keybindings, available: true });
const BOUND = [command("page.find", "cmd+f"), command("page.find.next", "cmd+g"), command("page.find.previous", "cmd+shift+g"), command("thread.find", "cmd+f")];

function handle() {
  const said: { type: string; id?: number; query?: string; step?: number; select?: boolean; keys?: unknown[] }[] = [];
  const port = { id: "doc", post: (msg: never) => { said.push(msg); }, present: () => true, element: document.createElement("div"), focusShell: vi.fn(), focusPage: vi.fn(), evict: vi.fn(), document: {}, taken: false } as unknown as PageHandle;
  return { port, said, of: (type: string) => said.filter((m) => m.type === "cf:view:" + type) };
}
type Find = ReturnType<typeof usePageFind>;
const finds: Record<string, Find> = {};

function Body({ id, port, on = true, fills = true, paneId = null }: { id: string; port: PageHandle | null; on?: boolean; fills?: boolean; paneId?: string | null }) {
  const box = useRef<HTMLDivElement>(null);
  const find = usePageFind({ id, fills, port, box, paneId, on });
  // oxlint-disable-next-line react/immutability -- the test's way to the hook
  finds[id] = find;
  return <section data-pane-id={paneId ?? id}>{find.bar}<div ref={box} data-testid={"box-" + id} /></section>;
}
const press = (id: string, key: string, more: KeyboardEventInit = {}) => {
  let took = false;
  act(() => { took = finds[id]?.chord({ key, code: "Key" + key.toUpperCase(), metaKey: true, ...more }) ?? false; });
  return took;
};
const answer = (id: string, msg: object) => { act(() => { finds[id]?.hear({ type: "cf:view:found", ...msg }); }); };
const field = () => screen.getByTestId<HTMLInputElement>("page-find-input");
const type = (query: string) => { fireEvent.change(field(), { target: { value: query } }); };
const count = () => screen.getByTestId("page-find-count").textContent;

beforeEach(() => { useCommandsStore.setState({ commands: BOUND }); });
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  usePageFindStore.setState({ byPage: {} });
});

it("gives the page the keys as the user has them, and again when they change", () => {
  const { port, of } = handle();
  render(<Body id="a" port={port} />);
  expect(of("findKeys").at(-1)?.keys).toEqual([
    { codes: ["KeyF"], key: "f", meta: true, ctrl: false, alt: false, shift: false },
    { codes: ["KeyG"], key: "g", meta: true, ctrl: false, alt: false, shift: false },
    { codes: ["KeyG"], key: "g", meta: true, ctrl: false, alt: false, shift: true },
  ]);
  act(() => { useCommandsStore.setState({ commands: [command("page.find", "ctrl+alt+3"), command("thread.find", "cmd+f")] }); });
  expect(of("findKeys").at(-1)?.keys).toEqual([{ codes: ["Digit3", "Numpad3"], key: "3", meta: false, ctrl: true, alt: true, shift: false }]);
  expect(press("a", "f")).toBe(false);
  expect(usePageFindStore.getState().byPage).toEqual({});
});

it("opens with the keyboard, asks for each query, and shows only the answer to the last", () => {
  const { port, of } = handle();
  render(<Body id="a" port={port} />);
  expect(press("a", "f")).toBe(true);
  expect(port.focusShell).toHaveBeenCalled();
  expect(document.activeElement).toBe(field());
  type("fo");
  const first = of("find").at(-1);
  type("fox");
  const last = of("find").at(-1);
  expect(last).toMatchObject({ query: "fox" });
  answer("a", { id: first?.id, index: 0, total: 9, capped: false });
  expect(count()).toBe("");
  answer("a", { id: last?.id, index: 1, total: 3, capped: false });
  expect(count()).toBe("2 of 3");
  fireEvent.keyDown(field(), { key: "Enter" });
  expect(of("find").at(-1)).toEqual({ type: "cf:view:find", id: last?.id, query: "fox", step: 1 });
  answer("a", { id: last?.id, index: 2, total: 10_000, capped: true });
  expect(count()).toBe("3 of 10000+");
});

it.each([
  { index: 0, total: 10_001, capped: true }, { index: 3, total: 3, capped: false }, { index: -2, total: 3, capped: false }, { index: 0.5, total: 3, capped: false },
  { index: 0, total: -1, capped: false }, { index: "0", total: 3, capped: false }, { index: 0, total: 3 }, { index: 0, total: Infinity, capped: false },
])("takes no count that cannot be one: %o", (said) => {
  const { port, of } = handle();
  render(<Body id="a" port={port} />);
  press("a", "f");
  type("fox");
  answer("a", { id: of("find").at(-1)?.id, ...said });
  expect(count()).toBe("");
});

it("keeps the last count for a moment, and not for a page that never answers", () => {
  vi.useFakeTimers();
  const { port, of } = handle();
  render(<Body id="a" port={port} />);
  press("a", "f");
  type("fo");
  answer("a", { id: of("find").at(-1)?.id, index: 0, total: 3, capped: false });
  type("fox");
  expect(count()).toBe("1 of 3");
  act(() => { vi.advanceTimersByTime(300); });
  expect(count()).toBe("");
  // The bar goes on.
  type("foxy");
  expect(field().value).toBe("foxy");
});

it("Escape gives the keyboard back to the page, at the match", () => {
  const { port, of } = handle();
  render(<Body id="a" port={port} />);
  press("a", "f");
  fireEvent.keyDown(field(), { key: "Escape" });
  expect(of("findEnd").some((m) => m.select)).toBe(true);
  expect(port.focusPage).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId("page-find")).toBeNull();
});

it("a step in the page leaves the keyboard there, and opens a closed bar", () => {
  const { port, of } = handle();
  render(<Body id="a" port={port} />);
  press("a", "g", { shiftKey: true });
  expect(field()).toBeTruthy();
  type("fox");
  vi.mocked(port.focusShell).mockClear();
  press("a", "g", { shiftKey: true });
  expect(of("find").at(-1)).toMatchObject({ step: -1 });
  expect(port.focusShell).not.toHaveBeenCalled();
});

it("tells every document what its tab's bar has, also one that another tab had", () => {
  const first = handle(), next = handle();
  const ui = render(<Body id="a" port={first.port} />);
  expect(first.of("findEnd")).toEqual([]);
  press("a", "f");
  type("fox");
  ui.rerender(<Body id="b" port={first.port} />);
  expect(first.of("findEnd")).toHaveLength(1);
  ui.rerender(<Body id="a" port={null} />);
  ui.rerender(<Body id="a" port={next.port} />);
  expect(next.said.map((m) => m.type)).toEqual(["cf:view:findKeys", "cf:view:find"]);
  expect(next.of("find")[0]).toMatchObject({ query: "fox" });
  // A bar that comes back with its document leaves the keyboard alone.
  expect(next.port.focusShell).not.toHaveBeenCalled();
});

describe("which page", () => {
  it("is the one whose key it was, with another beside it", () => {
    const a = handle(), b = handle();
    render(<><Body id="a" port={a.port} /><Body id="b" port={b.port} /></>);
    press("b", "f");
    expect(Object.keys(usePageFindStore.getState().byPage)).toEqual(["b"]);
  });

  it("is the one that last had the keyboard for the palette, once that has closed", () => {
    vi.useFakeTimers();
    const a = handle(), b = handle();
    render(<><Body id="a" port={a.port} /><Body id="b" port={b.port} /></>);
    finds.b?.entered();
    useUiStore.getState().openPalette();
    expect(presentPageFind("open")).toBe(true);
    expect(usePageFindStore.getState().byPage).toEqual({});
    act(() => {
      useUiStore.getState().closePalette();
      vi.runAllTimers();
    });
    expect(Object.keys(usePageFindStore.getState().byPage)).toEqual(["b"]);
  });

  it("is none that is behind another tab, not ready or drawn for a picture", () => {
    const { port } = handle();
    const ui = render(<Body id="a" port={port} on={false} />);
    expect(canSearchPage()).toBe(false);
    ui.rerender(<Body id="a" port={null} />);
    expect(canSearchPage()).toBe(false);
    expect(presentPageFind("open")).toBe(false);
    ui.rerender(<Body id="a" port={port} />);
    expect(canSearchPage()).toBe(true);
  });
});

it("a page in no tab of its own ends its find when it goes", () => {
  const { port } = handle();
  const ui = render(<Body id="card" port={port} fills={false} />);
  act(() => { openPageFind("card"); });
  ui.unmount();
  expect(usePageFindStore.getState().byPage).toEqual({});
});
