import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PageHandle } from "@/components/page/NativePage";
import { useCommandsStore } from "@/stores/commands";
import { usePageDialogsStore } from "@/stores/pageDialogs";
import type { CommandView } from "@/api/command";
import { closeTabAsked } from "@/shell/closeTab";

vi.mock("@/shell/closeTab", () => ({ closeTabAsked: vi.fn(() => Promise.resolve(null)) }));
vi.mock("@/lib/notify", () => ({ notify: vi.fn(() => "toast"), dismissNotice: vi.fn() }));
import { dismissNotice, notify, type Notice } from "@/lib/notify";
import { useLayoutStore } from "@/stores/layout";
import { ANSWER_MS, closePageDialogs, DRAW_MS, KEPT_GRACE_MS, KEPT_MS, pageDialogMessage, pageDialogSaid, type PageDialogPlace } from "./pageDialogHost";

function page(id = "0123456789abcdef0123456789abcdef", origin = "cf-document://" + id) {
  const post = vi.fn<(data: unknown, target: string) => void>();
  const native = vi.fn<(packet: Record<string, unknown>) => void>();
  const runKey = vi.fn<PageHandle["runKey"]>();
  const port = { id, origin, post, native, runKey } as unknown as PageHandle;
  const said = () => post.mock.calls.map(([data]) => data);
  return { port, post, native, runKey, said };
}
const front: PageDialogPlace = { capture: false, hidden: false, inPane: false };
const open = (port: PageHandle, key = "d1", place = front) => { pageDialogMessage({ type: "cf:view:window", op: "open", key }, port, place); };

beforeEach(() => { vi.useFakeTimers(); });

afterEach(() => {
  vi.mocked(notify).mockClear();
  vi.mocked(dismissNotice).mockClear();
  vi.clearAllTimers();
  vi.useRealTimers();
  usePageDialogsStore.setState({ list: [] });
  document.body.replaceChildren();
});

describe("a page's dialog (pageDialogHost.ts)", () => {
  it("opens for a page on screen in front: the window expects it before the page hears it may open it", () => {
    const { port, native, post } = page();
    open(port);
    expect(native).toHaveBeenCalledExactlyOnceWith({ type: "dialog-expect", key: "d1" });
    expect(post).toHaveBeenCalledExactlyOnceWith({ type: "cf:view:window", key: "d1", op: "ready", ok: true }, "*");
    expect(native.mock.invocationCallOrder[0]).toBeLessThan(post.mock.invocationCallOrder[0] ?? 0);
    expect(usePageDialogsStore.getState().list).toMatchObject([{ id: port.id + ":d1", key: "d1", opened: false, drawn: false, inPane: false }]);
  });

  it.each([
    ["a picture", { ...front, capture: true }, undefined, "a picture of a page opens no dialog"],
    ["a page behind another tab", { ...front, hidden: true }, undefined, "the page is not on screen"],
    ["an artifact, whose origin is opaque", front, "null", "this page opens no dialog over the app"],
  ])("refuses %s rather than keeping it for later", (_, place, origin, error) => {
    const { port, native, said } = page(undefined, origin);
    open(port, "d1", place);
    expect(said()).toEqual([{ type: "cf:view:window", key: "d1", op: "ready", ok: false, error }]);
    expect(native).not.toHaveBeenCalled();
    expect(usePageDialogsStore.getState().list).toEqual([]);
  });

  it("opens in a browser's frame over the pane, where every page's origin is opaque", () => {
    const { port, said } = page(undefined, "null");
    open(port, "d1", { ...front, inPane: true });
    expect(said()).toEqual([{ type: "cf:view:window", key: "d1", op: "ready", ok: true, inPane: true }]);
  });

  it("refuses one over the app's own dialog, or another page's, but not over its own", () => {
    const app = document.createElement("div");
    app.dataset.slot = "dialog-content";
    app.dataset.state = "open";
    document.body.append(app);
    const { port, said } = page();
    open(port);
    expect(said().at(-1)).toMatchObject({ ok: false, error: "the app is showing a dialog" });
    app.remove();
    open(port, "d2");
    expect(said().at(-1)).toMatchObject({ ok: true });
    // Its own dialog's layer on top (PageDialogs.tsx): a step further, a dialog from its dialog.
    const own = document.createElement("div");
    own.dataset.slot = "dialog-content";
    own.dataset.state = "open";
    own.dataset.pluginDialog = port.id + ":d2";
    document.body.append(own);
    open(port, "d3");
    expect(said().at(-1)).toMatchObject({ key: "d3", ok: true });
    const other = page("fedcba9876543210fedcba9876543210");
    open(other.port);
    expect(other.said()).toEqual([expect.objectContaining({ ok: false, error: "the app is showing a dialog" })]);
  });

  it("refuses a key it has open, one past three, and a key that is not one", () => {
    const { port, said, native } = page();
    open(port, "a");
    open(port, "a");
    expect(said().at(-1)).toMatchObject({ ok: false, error: "that dialog is open already" });
    open(port, "b");
    open(port, "c");
    open(port, "d");
    expect(said().at(-1)).toMatchObject({ key: "d", ok: false, error: "a page has at most 3 dialogs open" });
    native.mockClear();
    const posts = said().length;
    for (const key of ["", "a b", "x".repeat(65), 7]) pageDialogMessage({ op: "open", key }, port, front);
    expect(said()).toHaveLength(posts);
    expect(native).not.toHaveBeenCalled();
  });

  it("is shown once the page drew it, and closes when the page closes it", () => {
    const { port, native } = page();
    open(port);
    pageDialogSaid({ type: "dialog-opened", key: "d1" }, port);
    pageDialogMessage({ op: "drawn", key: "d1" }, port, front);
    expect(usePageDialogsStore.getState().list).toMatchObject([{ opened: true, drawn: true }]);
    pageDialogMessage({ op: "close", key: "d1" }, port, front);
    expect(native).toHaveBeenLastCalledWith({ type: "dialog-close", key: "d1" });
    expect(usePageDialogsStore.getState().list).toEqual([]);
  });

  it("tells the page that its dialog went when the window closed it, once", () => {
    const { port, said } = page();
    open(port);
    pageDialogSaid({ type: "dialog-closed", key: "d1" }, port);
    pageDialogSaid({ type: "dialog-closed", key: "d1" }, port);
    expect(said().filter((d) => (d as { op: string }).op === "gone")).toEqual([{ type: "cf:view:window", key: "d1", op: "gone" }]);
    expect(usePageDialogsStore.getState().list).toEqual([]);
  });

  it("closes all of a page's dialogs, and only its, as it leaves the screen", () => {
    const one = page();
    const two = page("fedcba9876543210fedcba9876543210");
    open(one.port, "a");
    open(one.port, "b");
    open(two.port, "a");
    closePageDialogs(one.port);
    expect(one.native.mock.calls.filter(([p]) => p.type === "dialog-close")).toEqual([[{ type: "dialog-close", key: "a" }], [{ type: "dialog-close", key: "b" }]]);
    expect(one.said().filter((d) => (d as { op: string }).op === "gone")).toHaveLength(2);
    expect(usePageDialogsStore.getState().list.map((d) => d.docId)).toEqual([two.port.id]);
  });

  it("passes a close the user asks for to the page, which may keep its dialog open", () => {
    const { port, said } = page();
    open(port);
    usePageDialogsStore.getState().list[0]?.request("escape");
    expect(said().at(-1)).toEqual({ type: "cf:view:window", key: "d1", op: "request", reason: "escape", n: expect.any(Number) as number });
    expect(usePageDialogsStore.getState().list).toHaveLength(1);
  });
});

describe("a page that hangs does not lock the app (pageDialogHost.ts)", () => {
  const gone = (said: () => unknown[]) => said().filter((d) => (d as { op: string }).op === "gone");
  const drawn = (port: PageHandle, key = "d1") => {
    pageDialogSaid({ type: "dialog-opened", key }, port);
    pageDialogMessage({ op: "drawn", key }, port, front);
  };

  it("closes a dialog the page does not draw in time, and the page hears that it went", () => {
    const { port, native, said } = page();
    open(port);
    pageDialogSaid({ type: "dialog-opened", key: "d1" }, port);
    vi.advanceTimersByTime(DRAW_MS - 1);
    expect(usePageDialogsStore.getState().list).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(native).toHaveBeenLastCalledWith({ type: "dialog-close", key: "d1" });
    expect(usePageDialogsStore.getState().list).toEqual([]);
    expect(gone(said)).toEqual([{ type: "cf:view:window", key: "d1", op: "gone" }]);
  });

  it("keeps one that was drawn in time", () => {
    const { port } = page();
    open(port);
    drawn(port);
    vi.advanceTimersByTime(DRAW_MS * 2);
    expect(usePageDialogsStore.getState().list).toHaveLength(1);
  });

  it("keeps a dialog whose page refuses to close it, as long as it answers", () => {
    const { port, said } = page();
    open(port);
    drawn(port);
    for (const reason of ["escape", "outside"] as const) {
      usePageDialogsStore.getState().list[0]?.request(reason);
      const { n } = said().at(-1) as { n: number };
      vi.advanceTimersByTime(ANSWER_MS - 1);
      pageDialogMessage({ op: "answer", key: "d1", n }, port, front);
      vi.advanceTimersByTime(ANSWER_MS);
    }
    expect(usePageDialogsStore.getState().list).toHaveLength(1);
    expect(gone(said)).toEqual([]);
  });

  it("closes the dialog of a page that does not answer a close the user asked for", () => {
    const { port, native, said } = page();
    open(port);
    drawn(port);
    usePageDialogsStore.getState().list[0]?.request("escape");
    // An answer to another question is no answer to this one.
    pageDialogMessage({ op: "answer", key: "d1", n: -1 }, port, front);
    vi.advanceTimersByTime(ANSWER_MS);
    expect(native).toHaveBeenLastCalledWith({ type: "dialog-close", key: "d1" });
    expect(usePageDialogsStore.getState().list).toEqual([]);
    expect(gone(said)).toHaveLength(1);
  });

  it("asks a page that Escape was pressed in its dialog whether it is there, and closes it if not", () => {
    const { port, said } = page();
    open(port);
    drawn(port);
    pageDialogSaid({ type: "dialog-escape", key: "d1" }, port);
    const probe = said().at(-1) as { op: string; n: number };
    expect(probe).toEqual({ type: "cf:view:window", key: "d1", op: "probe", n: expect.any(Number) as number });
    pageDialogMessage({ op: "answer", key: "d1", n: probe.n }, port, front);
    vi.advanceTimersByTime(ANSWER_MS);
    expect(usePageDialogsStore.getState().list).toHaveLength(1);
    pageDialogSaid({ type: "dialog-escape", key: "d1" }, port);
    vi.advanceTimersByTime(ANSWER_MS);
    expect(usePageDialogsStore.getState().list).toEqual([]);
    expect(gone(said)).toHaveLength(1);
  });

  it("forgets its questions once the page closed the dialog itself", () => {
    const { port, said } = page();
    open(port);
    drawn(port);
    usePageDialogsStore.getState().list[0]?.request("escape");
    pageDialogMessage({ op: "close", key: "d1" }, port, front);
    open(port);
    drawn(port);
    vi.advanceTimersByTime(ANSWER_MS);
    expect(usePageDialogsStore.getState().list).toHaveLength(1);
    expect(gone(said)).toEqual([]);
  });
});

// The dialog's document hears no chord of the app's itself: the window passes on what it saw pressed.
describe("a chord pressed in a page's dialog (pageDialogHost.ts)", () => {
  const command = (name: string, chord: string) => ({ name, title: name, description: "", category: "X", args: [], keybindings: [chord], available: true }) as CommandView;
  const press = (key: string, more: { shiftKey?: boolean } = {}) => ({ key, metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, ...more });

  it("closes the dialog's own tab, wherever that is now, and runs nothing else behind the dialog", () => {
    useCommandsStore.setState({ commands: [command("tab.close", "cmd+w"), command("thread.archive", "cmd+shift+a"), command("dictation.toggle", "cmd+shift+d")] });
    const layer = document.createElement("div");
    Object.assign(layer.dataset, { slot: "dialog-content", state: "open", pluginDialog: "doc:d1" });
    document.body.append(layer);
    const { port, runKey } = page();
    const tab = { tabId: "t1", paneId: "p1" };
    pageDialogSaid({ type: "dialog-chord", key: "d1", press: press("A", { shiftKey: true }) }, port, tab);
    pageDialogSaid({ type: "dialog-chord", key: "d1", press: press("k") }, port, tab);
    expect(runKey).not.toHaveBeenCalled();
    expect(closeTabAsked).not.toHaveBeenCalled();
    pageDialogSaid({ type: "dialog-chord", key: "d1", press: press("w") }, port, tab);
    expect(closeTabAsked).toHaveBeenCalledExactlyOnceWith("t1");
    // What runs over any dialog runs as a key pressed in the page.
    pageDialogSaid({ type: "dialog-chord", key: "d1", press: press("D", { shiftKey: true }) }, port, tab);
    expect(runKey).toHaveBeenCalledExactlyOnceWith(press("D", { shiftKey: true }), { paneId: "p1", vouched: true });
  });
});

// A page may refuse to close its dialog, and answer every time: after three such Escapes the app offers
// the way out itself, closing it as its owner going would.
describe("the way out of a dialog that keeps refusing (pageDialogHost.ts)", () => {
  const drawn = (port: PageHandle, key = "d1") => {
    pageDialogSaid({ type: "dialog-opened", key }, port);
    pageDialogMessage({ op: "drawn", key }, port, front);
  };
  /** Escape in the dialog, as the window tells of it, and the page's answer at once: it keeps it open. */
  const escape = (port: PageHandle, said: () => unknown[], key = "d1") => {
    pageDialogSaid({ type: "dialog-escape", key }, port);
    const { n } = said().at(-1) as { n: number };
    pageDialogMessage({ op: "answer", key, n }, port, front);
  };
  const shown = () => vi.mocked(notify).mock.calls.map(([n]) => n);
  const tab = (name: string, title: string) => {
    useLayoutStore.setState({ tabs: { t1: { name, title } } } as unknown as Partial<ReturnType<typeof useLayoutStore.getState>>);
  };

  it("offers it once three Escapes in 5 s were answered and the dialog is still open half a second on", () => {
    tab("", "Releases");
    const { port, said } = page();
    open(port, "d1", { ...front, tabId: "t1" });
    drawn(port);
    escape(port, said);
    escape(port, said);
    escape(port, said);
    vi.advanceTimersByTime(KEPT_GRACE_MS - 1);
    expect(shown()).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(shown()).toEqual([expect.objectContaining({ title: "Releases keeps its dialog open.", action: expect.objectContaining({ label: "Close it" }) as unknown })]);
  });

  it("closes the dialog with its button as the app's own end: the window closes it and the page hears it went", () => {
    const { port, native, said } = page();
    open(port);
    drawn(port);
    for (let i = 0; i < 3; i++) escape(port, said);
    vi.advanceTimersByTime(KEPT_GRACE_MS);
    (shown()[0] as Notice).action?.onClick();
    expect(native).toHaveBeenLastCalledWith({ type: "dialog-close", key: "d1" });
    expect(said().at(-1)).toEqual({ type: "cf:view:window", key: "d1", op: "gone" });
    expect(usePageDialogsStore.getState().list).toEqual([]);
  });

  it("counts Escape while the app had the keyboard too (the layer's request), not a press outside", () => {
    const { port, said } = page();
    open(port);
    drawn(port);
    const request = (reason: "escape" | "outside") => {
      usePageDialogsStore.getState().list[0]?.request(reason);
      const { n } = said().at(-1) as { n: number };
      pageDialogMessage({ op: "answer", key: "d1", n }, port, front);
    };
    request("outside");
    request("outside");
    request("escape");
    request("escape");
    vi.advanceTimersByTime(KEPT_GRACE_MS);
    expect(shown()).toEqual([]);
    escape(port, said);
    vi.advanceTimersByTime(KEPT_GRACE_MS);
    expect(shown()).toHaveLength(1);
  });

  it("offers nothing when the page closes its dialog after its answer, within the half second", () => {
    const { port, said } = page();
    open(port);
    drawn(port);
    for (let i = 0; i < 3; i++) escape(port, said);
    pageDialogMessage({ op: "close", key: "d1" }, port, front);
    vi.advanceTimersByTime(KEPT_GRACE_MS * 2);
    expect(shown()).toEqual([]);
  });

  it("counts only within 5 s, only what it asked, and starts again after offering it", () => {
    const { port, said } = page();
    open(port);
    drawn(port);
    escape(port, said);
    escape(port, said);
    vi.advanceTimersByTime(KEPT_MS);
    escape(port, said);
    // An answer the app did not ask for, or one given twice, is no Escape.
    pageDialogMessage({ op: "answer", key: "d1", n: 12345 }, port, front);
    pageDialogSaid({ type: "dialog-escape", key: "d1" }, port);
    const { n } = said().at(-1) as { n: number };
    pageDialogMessage({ op: "answer", key: "d1", n }, port, front);
    pageDialogMessage({ op: "answer", key: "d1", n }, port, front);
    vi.advanceTimersByTime(KEPT_GRACE_MS);
    expect(shown()).toEqual([]);
    escape(port, said);
    vi.advanceTimersByTime(KEPT_GRACE_MS);
    expect(shown()).toHaveLength(1);
    // Three more offer it again.
    escape(port, said);
    escape(port, said);
    vi.advanceTimersByTime(KEPT_GRACE_MS);
    expect(shown()).toHaveLength(1);
    escape(port, said);
    vi.advanceTimersByTime(KEPT_GRACE_MS);
    expect(shown()).toHaveLength(2);
  });

  it("takes its toast away when the dialog goes, whatever closed it", () => {
    const { port, said } = page();
    open(port);
    drawn(port);
    for (let i = 0; i < 3; i++) escape(port, said);
    vi.advanceTimersByTime(KEPT_GRACE_MS);
    const { id } = shown()[0] as Notice;
    pageDialogMessage({ op: "close", key: "d1" }, port, front);
    expect(dismissNotice).toHaveBeenCalledExactlyOnceWith(id);
  });
});
