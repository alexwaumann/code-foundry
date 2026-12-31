import { afterEach, describe, expect, it, vi } from "vitest";
import type { PageHandle } from "@/components/page/NativePage";
import { usePageDialogsStore } from "@/stores/pageDialogs";
import { closePageDialogs, pageDialogMessage, pageDialogSaid } from "./pageDialogHost";

function page(id = "0123456789abcdef0123456789abcdef", origin = "cf-document://" + id) {
  const post = vi.fn<(data: unknown, target: string) => void>();
  const native = vi.fn<(packet: Record<string, unknown>) => void>();
  const port = { id, origin, post, native } as unknown as PageHandle;
  const said = () => post.mock.calls.map(([data]) => data);
  return { port, post, native, said };
}
const front = { capture: false, hidden: false, inPane: false };
const open = (port: PageHandle, key = "d1", place = front) => { pageDialogMessage({ type: "cf:view:window", op: "open", key }, port, place); };

afterEach(() => {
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
    expect(said().at(-1)).toEqual({ type: "cf:view:window", key: "d1", op: "request", reason: "escape" });
    expect(usePageDialogsStore.getState().list).toHaveLength(1);
  });
});
