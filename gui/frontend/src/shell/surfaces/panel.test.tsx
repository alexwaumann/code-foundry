import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import { FileText } from "lucide-react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { usePanelKey } from "@/shell/panelKeyContext";
import type { Tab } from "@/shell/host";
import type { SurfaceSpec } from "@/surfaces/types";
import type { TabEntry } from "@/stores/layout";
import { answerConfirm, useConfirmStore } from "@/stores/confirm";
import { HAND_IN_WAIT_MS, markUnheld } from "@/stores/pageUnheld";
import { panelSurface } from "./panel";
import { seamTab } from "../kinds";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const asked = () => useConfirmStore.getState().pending;

const entry = (over: Partial<TabEntry>): TabEntry => ({ id: "t-1", kind: "file", thread: "", key: "", params: { path: "/w/a.ts", line: "4" }, title: "", name: "", preview: false, paneId: "p-1", ...over });

function Probe() {
  return <span data-testid="key">{usePanelKey() || "(none)"}</span>;
}

const seen: [string, Tab][] = [];
const spec: SurfaceSpec = {
  kind: "files",
  title: "File",
  icon: FileText,
  available: () => "enabled",
  render: () => <Probe />,
  openDefault: () => null,
  beforeClose: (panelKey, tab) => {
    seen.push([panelKey, tab]);
    return Promise.resolve(false);
  },
  useUnsaved: (panelKey, tab) => panelKey === "thread:s-1" && tab.id === "files?path=%2Fw%2Fa.ts",
};

describe("a side panel surface as a shell tab", () => {
  it("renders a linked tab's body in its thread's panel key, an unlinked one in none", () => {
    const s = panelSurface("file", spec);
    render(<>{s.render(entry({ thread: "s-1" }))}</>);
    expect(screen.getByTestId("key").textContent).toBe("thread:s-1");
    cleanup();
    render(<>{s.render(entry({}))}</>);
    expect(screen.getByTestId("key").textContent).toBe("(none)");
  });

  it("asks the surface before a close and marks unsaved work, with the panel's key and the File tab's path id", async () => {
    const s = panelSurface("file", spec);
    const tab = entry({ thread: "s-1" });
    await expect(s.beforeClose?.(tab)).resolves.toBe(false);
    expect(seen.map(([k, t]) => [k, t.id, t.kind])).toEqual([["thread:s-1", "files?path=%2Fw%2Fa.ts", "files"]]);
    expect(renderHook(() => s.useUnsaved?.(tab)).result.current).toBe(true);
    expect(renderHook(() => s.useUnsaved?.(entry({ thread: "s-2" }))).result.current).toBe(false);
  });

  it("marks a tab whose page has text that Code Foundry does not hold, and asks before it closes", async () => {
    const s = panelSurface("diff", { ...spec, kind: "diff", beforeClose: undefined, useUnsaved: undefined });
    const tab = entry({ id: "t-9", kind: "diff", name: "Changes" });
    const { result } = renderHook(() => s.useUnsaved?.(tab));
    expect(result.current).toBe(false);
    expect(s.beforeClose?.(tab)).toBe(true);
    let unmark = () => {};
    act(() => { unmark = markUnheld("t-9"); });
    expect(result.current).toBe(true);
    // A page that cannot hand the text in: it is asked about as only the page's.
    const kept = s.beforeClose?.(tab);
    await vi.waitFor(() => { expect(asked()).toMatchObject({ options: { title: "Discard your text in Changes?", buttons: [{ label: "Discard" }], cancelLabel: "Keep editing" } }); });
    act(() => { answerConfirm(false); });
    await expect(kept).resolves.toBe(false);
    const closed = s.beforeClose?.(tab);
    await vi.waitFor(() => { expect(asked()).not.toBeNull(); });
    act(() => { answerConfirm(true); });
    await expect(closed).resolves.toBe(true);
    act(() => { unmark(); });
    expect(result.current).toBe(false);
  });

  it("asks the surface's own question too once the text may go", async () => {
    seen.length = 0;
    const s = panelSurface("file", spec);
    const tab = entry({ id: "t-8", thread: "s-1" });
    const unmark = markUnheld("t-8");
    const closed = s.beforeClose?.(tab);
    await vi.waitFor(() => { expect(asked()).not.toBeNull(); });
    expect(seen).toEqual([]);
    act(() => { answerConfirm(true); });
    // The File tab's own question keeps it here.
    await expect(closed).resolves.toBe(false);
    expect(seen).toHaveLength(1);
    unmark();
  });

  it("has the page hand the text in first, and then asks only the surface's own question, about text Code Foundry holds", async () => {
    seen.length = 0;
    const s = panelSurface("file", spec);
    const tab = entry({ id: "t-7", thread: "s-1" });
    const handIn = vi.fn(() => Promise.resolve(true));
    const unmark = markUnheld("t-7", handIn);
    await expect(s.beforeClose?.(tab)).resolves.toBe(false);
    expect(handIn).toHaveBeenCalledTimes(1);
    expect(asked()).toBeNull();
    expect(seen).toHaveLength(1);
    unmark();
  });

  it("asks about the text as the page's alone when the page does not hand it in, or not in time", async () => {
    const s = panelSurface("diff", { ...spec, kind: "diff", beforeClose: undefined, useUnsaved: undefined });
    const tab = entry({ id: "t-6", kind: "diff", name: "Changes" });
    let unmark = markUnheld("t-6", () => Promise.resolve(false));
    const refused = s.beforeClose?.(tab);
    await vi.waitFor(() => { expect(asked()?.options.title).toBe("Discard your text in Changes?"); });
    act(() => { answerConfirm(false); });
    await expect(refused).resolves.toBe(false);
    unmark();
    vi.useFakeTimers();
    unmark = markUnheld("t-6", () => new Promise<boolean>(() => {}));
    const silent = s.beforeClose?.(tab);
    await vi.advanceTimersByTimeAsync(HAND_IN_WAIT_MS - 1);
    expect(asked()).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(asked()?.options.title).toBe("Discard your text in Changes?");
    act(() => { answerConfirm(true); });
    await expect(silent).resolves.toBe(true);
    unmark();
  });
});

describe("seamTab", () => {
  it("gives a File tab the side panel's id (its path), every other kind its layout id", () => {
    expect(seamTab(entry({})).id).toBe("files?path=%2Fw%2Fa.ts");
    expect(seamTab(entry({ kind: "diff", params: { project: "pj" } })).id).toBe("t-1");
    expect(seamTab(entry({ params: {} })).id).toBe("t-1");
  });
});

