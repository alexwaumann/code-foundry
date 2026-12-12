import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import clientScript from "../components/plugin/pageClient.js?raw";
import { Sortable } from "./Sortable";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("the plugin SDK and injected client", () => {
  it("shares a live source across late mounts, reconciles snapshots and keeps preferences local to the view", async () => {
    const post = vi.spyOn(window, "postMessage").mockImplementation(() => {});
    const page = new EventTarget();
    // Run the shipped script with an isolated message target, just as the native wrapper does.
    // oxlint-disable-next-line typescript/no-implied-eval
    const run = new Function("window", "parent", "addEventListener", clientScript) as (...args: unknown[]) => void;
    run(window, window, page.addEventListener.bind(page));
    const { useView, useThreads, usePreference, useDraft, useEvent, view } = await import("./view");
    function deliver(type: string, fields: object) {
      act(() => { page.dispatchEvent(new MessageEvent("message", { source: window, data: { type: "cf:view:" + type, ...fields } })); });
    }
    const counts = (type: string) => post.mock.calls.filter(([msg]) => (msg as { type: string }).type === "cf:view:" + type).length;
    const first = renderHook(() => ({ page: useView(), rows: useThreads(), count: usePreference("count", 0), draft: useDraft("count", 0) }));
    expect(first.result.current.page).toBeNull();
    expect(first.result.current.rows).toBeNull();
    expect(counts("watch")).toBe(0);
    deliver("snapshot", { instance: "demo/board/global", model: {}, version: 1, actions: [], reads: ["thread.list"], commands: [], theme: {}, events: ["threads"], state: { color: "blue" }, draft: { count: 9 } });
    expect(first.result.current.page?.model.threadId).toBeUndefined();
    expect(counts("watch")).toBe(1);
    expect(await view.open("terminal")).toBe(false);
    expect((await view.invoke("thread.pin", { pinned: false })).ok).toBe(false);
    expect(counts("invoke")).toBe(0);
    const rows = view.read("thread.list", { status: "idle", limit: 3 });
    expect(post.mock.calls.at(-1)?.[0]).toEqual({ type: "cf:view:read", id: 1, version: 1, command: "thread.list", args: { status: "idle", limit: 3 } });
    const result = { ok: true, asked: false, exitCode: 0, message: "", data: { threads: [{ id: "thread" }] } };
    deliver("response", { id: 1, result });
    expect(await rows).toEqual(result);
    act(() => {
      first.result.current.count[1](v => v + 1);
      first.result.current.count[1](v => v + 1);
    });
    expect(first.result.current.count[0]).toBe(2);
    expect(view.getSnapshot()?.state).toEqual({ color: "blue", count: 2 });
    act(() => { first.result.current.draft[1](v => v + 1); });
    expect(first.result.current.draft[0]).toBe(10);
    expect(first.result.current.count[0]).toBe(2);
    expect(counts("draft")).toBe(1);
    expect(counts("remember")).toBe(2);
    act(() => { view.remember(null); });
    deliver("snapshot", { instance: "demo/board/global", model: {}, version: 2, actions: [], theme: {}, events: ["threads"], state: { count: 2 }, draft: { count: 9 } });
    expect(first.result.current.count[0]).toBe(0);
    expect(first.result.current.draft[0]).toBe(10);
    const list = (threadList: object) => { deliver("event", { source: "threads", event: { threadList } }); };
    list({ snapshot: { threads: [{ id: "a" }, { id: "b" }] } });
    const second = renderHook(useThreads);
    expect(second.result.current).toEqual([{ id: "a" }, { id: "b" }]);
    first.unmount();
    expect(counts("unwatch")).toBe(0);
    list({ updated: { id: "a", name: "ready" } });
    list({ removedId: "b" });
    expect(second.result.current).toEqual([{ id: "a", name: "ready" }]);
    const seen: number[] = [];
    const other = renderHook((n: number) => { useEvent("threads", () => { seen.push(n); }); }, { initialProps: 1 });
    other.rerender(2);
    list({ snapshot: {} });
    expect(seen).toEqual([2]);
    expect(second.result.current).toEqual([]);
    second.unmount();
    other.unmount();
    expect(counts("watch")).toBe(1);
    expect(counts("unwatch")).toBe(1);
    const again = renderHook(useThreads);
    expect(again.result.current).toBeNull();
    again.unmount();
  });
});

describe("Sortable", () => {
  function list(items: string[], onReorder: (keys: string[]) => void) {
    return <Sortable items={items} getLabel={(key) => key} label="Pinned" renderItem={(key) => key} onReorder={onReorder} />;
  }

  it("supports repeated keyboard moves with focus and live feedback", () => {
    function Demo() {
      const [items, set] = useState(["a", "b", "c"]);
      return list(items, set);
    }
    render(<Demo />);
    const handle = screen.getByLabelText("Move a");
    handle.focus();
    fireEvent.keyDown(handle, { key: "ArrowDown" });
    expect(screen.getByRole("status").textContent).toBe("a moved to 2 of 3");
    expect(document.activeElement).toBe(handle);
    fireEvent.keyDown(handle, { key: "End" });
    expect(document.activeElement).toBe(handle);
    expect(screen.getByRole("list").textContent).toBe("bca");
    fireEvent.keyDown(handle, { key: "Home" });
    expect(screen.getByRole("list").textContent).toBe("abc");
  });

  it("commits once on drop and cancels on Escape, outside drops and intervening list changes", () => {
    const changed = vi.fn();
    const ui = render(list(["a", "b", "c"], changed));
    const handle = screen.getByLabelText("Move a");
    handle.setPointerCapture = vi.fn();
    const root = screen.getByRole("list");
    root.getBoundingClientRect = () => new DOMRect(0, 0, 200, 90);
    screen.getAllByRole("listitem").forEach((el, i) => { el.getBoundingClientRect = () => new DOMRect(0, 30 * i, 200, 30); });
    const at = (clientY: number) => ({ pointerId: 7, button: 0, clientX: 30, clientY });
    function begin() {
      fireEvent.pointerDown(handle, at(5));
      fireEvent.pointerMove(handle, at(85));
      expect(changed).not.toHaveBeenCalled();
    }
    begin();
    fireEvent.keyDown(handle, { key: "Escape" });
    fireEvent.pointerUp(handle, at(85));
    begin();
    fireEvent.pointerUp(handle, at(115));
    begin();
    ui.rerender(list(["a", "c", "b"], changed));
    fireEvent.pointerUp(handle, at(85));
    begin();
    fireEvent.pointerUp(handle, at(85));
    expect(changed).toHaveBeenCalledExactlyOnceWith(["c", "b", "a"]);
  });
});
