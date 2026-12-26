import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NativePage, type PageHandle, type PageMessage } from "./NativePage";

/** One document that goes from one tab of its group to the next (NativePage, pageDocuments). */

const packets: Record<string, unknown>[] = [];
const said = (type: string) => packets.filter((p) => p.type === type).map((p) => p.id);
const onMessage = vi.fn<(message: PageMessage) => void>();
const onFailed = vi.fn();
let handles: Record<string, PageHandle | null> = {};
const attaches: Record<string, (handle: PageHandle | null) => void> = {};

function page(tab: string, { group = "files", fresh = false, backgrounded = false }: { group?: string | null; fresh?: boolean; backgrounded?: boolean } = {}) {
  const attach = (attaches[tab] ??= (handle) => { handles[tab] = handle; });
  return (
    <NativePage key={tab} srcDoc="<p>file</p>" packageSession="s" group={group ?? undefined} fresh={fresh} attach={attach} scheme="dark" background="#000" name={tab} testId={tab}
      blocked={false} backgrounded={backgrounded} onEnter={() => {}} onMessage={onMessage} onLoad={() => {}} onFailed={onFailed} />
  );
}
function deliver(id: string | undefined, packet: object) {
  act(() => { window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id, packet, present: true } })); });
}
const message = (data: unknown) => ({ type: "message", origin: "null", json: JSON.stringify(data) });
const fit = (tab: string) => {
  const handle = handles[tab];
  if (handle) handle.document.fit = true;
};

beforeEach(() => {
  packets.length = 0;
  handles = {};
  onMessage.mockReset();
  onFailed.mockReset();
  vi.useFakeTimers();
  vi.stubGlobal("webkit", { messageHandlers: { pageViews: { postMessage: (p: Record<string, unknown>) => packets.push(p) } } });
});
afterEach(() => {
  cleanup();
  window.dispatchEvent(new Event("pagehide"));
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("is hidden at once, and goes on with the next tab as it is", async () => {
  const tab = render(page("a"));
  const id = handles.a?.id;
  expect(handles.a?.taken).toBe(false);
  deliver(id, { type: "ready" });
  fit("a");
  const old = handles.a;
  tab.rerender(<p />);
  expect(packets.at(-1)).toEqual({ type: "layout", x: 0, y: 0, w: 0, h: 0, blocked: true, exclude: [], id });
  // What it says until then is for the next tab to hear.
  deliver(id, message("late"));
  deliver("another", message("other"));
  expect(onMessage).not.toHaveBeenCalled();
  const before = packets.length;
  tab.rerender(page("b"));
  expect(handles.b).toMatchObject({ id, taken: true });
  expect(onMessage).not.toHaveBeenCalled();
  await act(async () => { await Promise.resolve(); });
  expect(onMessage.mock.calls).toEqual([[{ origin: "null", data: "late" }]]);
  expect(said("mount")).toEqual([id]);
  // The next tab gives it its theme and its own name.
  expect(packets.slice(before).map((p) => p.type)).toEqual(["layout", "theme", "label"]);
  expect(packets.at(-1)).toMatchObject({ type: "label", name: "b" });
  // The tab it had has nothing more to say to it, and its bridge is known to work.
  const sent = packets.length;
  old?.post("late", "*");
  old?.focusShell();
  act(() => { vi.advanceTimersByTime(10_000); });
  expect(packets).toHaveLength(sent);
  expect(onFailed).not.toHaveBeenCalled();
  expect(said("close")).toEqual([]);
});

it("is closed when no tab takes it in two seconds, and with the window", () => {
  for (const end of [() => { vi.advanceTimersByTime(1); }, () => { window.dispatchEvent(new Event("pagehide")); }]) {
    packets.length = 0;
    const tab = render(page("a"));
    fit("a");
    tab.unmount();
    vi.advanceTimersByTime(1999);
    expect(said("close")).toEqual([]);
    end();
    expect(said("close")).toEqual(said("mount"));
    vi.advanceTimersByTime(5000);
    expect(said("close")).toHaveLength(1);
  }
});

it("is closed at once without a group, and before its page runs or after it went wrong", () => {
  for (const [group, is] of [[null, true], ["files", undefined], ["files", false]] as const) {
    packets.length = 0;
    const tab = render(page("a", { group }));
    if (handles.a && is !== undefined) handles.a.document.fit = is;
    tab.unmount();
    expect(said("close")).toEqual(said("mount"));
  }
});

it("goes to a tab of its group only, the last one left first, and to none that wants its own", () => {
  const tab = render([page("a"), page("b"), page("c", { group: "other files" })]);
  const [a, b] = [handles.a?.id, handles.b?.id];
  for (const name of ["a", "b", "c"]) fit(name);
  tab.rerender([page("b"), page("c", { group: "other files" })]);
  tab.rerender([page("c", { group: "other files" })]);
  tab.rerender([page("c", { group: "other files" }), page("d", { group: null }), page("e", { fresh: true })]);
  expect([handles.d?.taken, handles.e?.taken]).toEqual([false, false]);
  tab.rerender([page("c", { group: "other files" }), page("f"), page("g"), page("h")]);
  expect([handles.f?.id, handles.g?.id, handles.h?.taken]).toEqual([b, a, false]);
});

it("keeps the document itself when the cache lets its tab go, not only its process", () => {
  render([page("a"), page("b", { group: null })]);
  handles.a?.evict();
  handles.b?.evict();
  expect(said("evict")).toEqual([handles.b?.id]);
});
