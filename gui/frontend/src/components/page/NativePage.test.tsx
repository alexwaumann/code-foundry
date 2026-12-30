import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { artifactOwner, useBackgroundCounts, useBackgroundPanes, useRetainedPages } from "@/shell/pageCache";
import { ShellPaneContext } from "@/shell/paneContext";
import { activeThemeSlots } from "@/lib/theme";
import { HtmlFrame, HTML_PREVIEW_SANDBOX, THREAD_PAGE_SANDBOX } from "./HtmlFrame";
import { HtmlPreview } from "./HtmlPreview";
import { DedicatedHtml } from "./DedicatedHtml";
import { usePreviewNavigation } from "./usePreviewNavigation";
import type { PageAccessView } from "@/api/page";

const { documentBytes, read } = vi.hoisted(() => ({ documentBytes: vi.fn(), read: vi.fn() }));
vi.mock("@/api/page", async (orig) => ({
  ...(await orig<typeof import("@/api/page")>()),
  getArtifactDocument: documentBytes,
}));
vi.mock("@/api/artifactResources", async (orig) => ({
  ...(await orig<typeof import("@/api/artifactResources")>()),
  readArtifactResource: read,
}));

const origin = "http://127.0.0.1:4100";
const url = origin + "/preview/a/page.html";
const received = vi.fn();
const messages: Record<string, unknown>[] = [];

vi.mock("@/stores/bridgeHost", () => ({
  createBridgeHost: (frame: { userPresent: () => boolean }) => ({
    receive: (data: unknown) => { received(data, frame.userPresent()); },
    loaded: () => {},
    dispose: () => {},
  }),
}));
vi.mock("@/api/files", async (orig) => ({
  ...(await orig<typeof import("@/api/files")>()),
  previewFile: () => Promise.resolve({ url, scope: "/tmp", singleFile: false }),
}));

beforeEach(() => {
  messages.length = 0;
  read.mockReset();
  documentBytes.mockReset();
  received.mockClear();
  vi.stubGlobal("webkit", { messageHandlers: { pageViews: { postMessage: (m: Record<string, unknown>) => messages.push(m) } } });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.removeItem("code-foundry.dedicatedHtml");
});

function mountAt(i = 0) {
  const m = messages.filter((m) => m.type === "mount")[i];
  if (!m || typeof m.id !== "string" || typeof m.src !== "string") throw new Error("missing mount");
  return { id: m.id, previewID: m.previewID, src: m.src, nonce: new URL(m.src).searchParams.get("cf-nonce"), sandbox: m.sandbox, background: m.background };
}

let presses = 0;
function deliver(id: string, packet: object, present = false) {
  act(() => {
    window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id, packet, present, press: present ? ++presses : 0 } }));
  });
}

describe("direct artifact documents", () => {
  const access: PageAccessView = {
    path: "/real/board.html", trusted: true, artifactId: "a", documentId: "d", artifactSdk: true, ownerThread: "", ownerSource: "",
    owners: [], unavailableReason: "",
  };
  function Tab({ page }: { page: PageAccessView }) {
    const navigation = usePreviewNavigation(page.documentId, "1");
    return <DedicatedHtml navigation={navigation} name="board" testId="board" url={url} access={page} onPageErrors={pageErrors} onOutdated={onOutdated} />;
  }
  const pageErrors = vi.fn();
  const onOutdated = vi.fn();
  const tab = (page = access) => <Tab page={page} />;
  const entry = new TextEncoder().encode("<!-- cf:artifact v1 -->\n<main>Verified entry</main>");
  const ask = { type: "message", origin: "null", json: JSON.stringify({
    type: "cf:view:read", id: 3, command: "pr.list", args: {}, version: 1, path: "/other", artifactId: "spoof", documentId: "spoof",
  }) };

  it("uses only verified bytes and binds requests to the mounted document, even before ready", async () => {
    documentBytes.mockResolvedValue(entry);
    read.mockReturnValue(new Promise(() => {}));
    const view = render(tab());
    await screen.findByTestId("board");
    const mount = messages.find(m => m.type === "mount");
    if (!mount || typeof mount.id !== "string") throw new Error("missing mount");
    expect(mount.srcDoc).toContain("<main>Verified entry</main>");
    expect(mount.src).toBeUndefined();
    expect(mount.packageSession).toBeUndefined();
    // Only a plugin's page may cover the screen.
    expect(mount.fullscreen).toBeUndefined();
    deliver(mount.id, { ...ask, origin });
    deliver("retired", ask);
    expect(read).not.toHaveBeenCalled();
    deliver(mount.id, ask);
    expect(read).toHaveBeenCalledExactlyOnceWith({ path: access.path, artifactId: "a", documentId: "d", resource: "pr.list", argsJson: "{}" }, expect.any(AbortSignal));
    view.rerender(tab({ ...access, documentId: "next" }));
    await waitFor(() => { expect(messages).toContainEqual({ type: "close", id: mount.id }); });
    expect(read.mock.calls[0]?.[1]).toHaveProperty("aborted", true);
    deliver(mount.id, ask);
    expect(read).toHaveBeenCalledTimes(1);
    expect(documentBytes).toHaveBeenCalledTimes(2);
  });

  it("lists the failures a document survived until it loads again, and shows an error only for one that broke it", async () => {
    documentBytes.mockResolvedValue(entry);
    pageErrors.mockReset();
    const view = render(tab());
    await screen.findByTestId("board");
    expect(screen.getByTestId("file-loading")).toBeTruthy();
    const say = (id: string, msg: object) => { deliver(id, { type: "message", origin: "null", json: JSON.stringify(msg) }); };
    const mounted = () => String(messages.filter(m => m.type === "mount").at(-1)?.id);
    const id = mounted();
    say(id, { type: "cf:view:ready" });
    expect(screen.queryByTestId("file-loading")).toBeNull();
    const failure = { type: "cf:view:error", kind: "rejection", message: "TypeError: Load failed", where: "" };
    say(id, failure);
    say(id, failure);
    expect(pageErrors).toHaveBeenLastCalledWith([expect.objectContaining({ call: "Unhandled rejection", message: "TypeError: Load failed", count: 2 })]);
    expect(screen.queryByTestId("artifact-error")).toBeNull();
    view.rerender(tab({ ...access, documentId: "next" }));
    expect(pageErrors).toHaveBeenLastCalledWith([]);
    await waitFor(() => { expect(messages.filter(m => m.type === "mount")).toHaveLength(2); });
    say(mounted(), { type: "cf:view:failed", message: "x" });
    expect(screen.getByTestId("artifact-error")).toBeTruthy();
  });

  it("asks for an update of a page with the earlier first line once it wants something, and keeps its actions off until the user says it works", async () => {
    documentBytes.mockResolvedValue(new TextEncoder().encode("<!-- cf:artifact -->\n<main>Board</main>"));
    read.mockReturnValue(new Promise(() => {}));
    onOutdated.mockReset();
    const view = render(tab());
    await screen.findByTestId("board");
    const id = String(messages.find(m => m.type === "mount")?.id);
    const say = (msg: object) => { deliver(id, { type: "message", origin: "null", json: JSON.stringify(msg) }, true); };
    const answers = () => messages.filter(m => m.type === "post").map(m => m.data as { id?: number; result?: object }).filter(m => m.result);
    say({ type: "cf:view:ready" });
    say({ type: "cf:view:background" });
    expect(onOutdated).not.toHaveBeenCalled();
    say(JSON.parse(ask.json) as object);
    expect(onOutdated).toHaveBeenLastCalledWith(true);
    expect(read).toHaveBeenCalledOnce();
    const pin = { type: "cf:view:invoke", command: "no.such", args: {}, version: 1 };
    say({ ...pin, id: 4 });
    expect(answers()).toMatchObject([{ id: 4, result: { ok: false, code: "unavailable", error: expect.stringContaining("written for an earlier Code Foundry") as string } }]);
    // The same document goes on, and its next action reaches the app.
    view.rerender(tab({ ...access, updateDismissed: true }));
    say({ ...pin, id: 5 });
    expect(answers().at(-1)).toMatchObject({ id: 5, result: { code: "invalid" } });
    expect(messages.filter(m => m.type === "mount")).toHaveLength(1);
    say({ type: "cf:view:failed", message: "cfView.on is not a function" });
    expect(screen.getByTestId("artifact-error")).toBeTruthy();
    expect(onOutdated).toHaveBeenLastCalledWith(true);
    view.unmount();
    expect(onOutdated).toHaveBeenLastCalledWith(false);
  });

  it("retains one verified binding across hide and admission, releasing it under pressure", async () => {
    documentBytes.mockResolvedValue(entry);
    function Host({ hidden, limit = "1" }: { hidden: boolean; limit?: string }) {
      useBackgroundPanes(limit, "");
      const retained = useRetainedPages("pane");
      const counts = useBackgroundCounts(artifactOwner);
      const navigation = usePreviewNavigation(access.documentId, "1");
      return (
        <ShellPaneContext.Provider value={{ paneId: "pane", tabId: "t-art", background: hidden, focused: !hidden }}>
          {(!hidden || retained.includes("t-art")) && <DedicatedHtml navigation={navigation} cacheTabId="t-art" name="board" testId="board" url={url} access={access} />}
          <output>{counts.active}/{counts.waiting}</output>
        </ShellPaneContext.Provider>
      );
    }
    const view = render(<Host hidden={false} />);
    await screen.findByTestId("board");
    const id = messages.find(m => m.type === "mount")?.id;
    if (typeof id !== "string") throw new Error("missing mount");
    const send = (data: object) => { deliver(id, { type: "message", origin: "null", json: JSON.stringify(data) }, true); };
    send({ type: "cf:view:ready" });
    send({ type: "cf:view:background" });
    expect(screen.getByText("0/0")).toBeTruthy();
    view.rerender(<Host hidden />);
    expect(screen.getByText("1/0")).toBeTruthy();
    expect(screen.getByTestId("board").dataset.nativePage).toBeUndefined();
    expect(messages).toContainEqual({ id, type: "layout", x: 0, y: 0, w: 0, h: 0, blocked: true, exclude: [] });
    view.rerender(<Host hidden limit="0" />);
    expect(screen.getByText("0/1")).toBeTruthy();
    view.rerender(<Host hidden={false} />);
    expect(screen.getByTestId("board").dataset.nativePage).toBe("ready");
    expect(documentBytes).toHaveBeenCalledOnce();
    expect(messages.filter(m => m.type === "mount")).toHaveLength(1);
    view.rerender(<Host hidden />);
    act(() => { window.dispatchEvent(new Event("cf-page-pressure")); });
    expect(screen.queryByTestId("board")).toBeNull();
    expect(messages).toContainEqual({ type: "close", id });
    expect(screen.getByText("0/0")).toBeTruthy();
  });

  it("never switches to the URL or an iframe on a failed or mismatched document", async () => {
    documentBytes.mockRejectedValueOnce(new Error("stale document")).mockResolvedValueOnce(new TextEncoder().encode("ordinary page"));
    render(tab());
    await screen.findByText("stale document");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByText("This document has changed.");
    expect(messages).toHaveLength(0);
    expect(document.querySelector("iframe")).toBeNull();
  });

  it("keeps a verified file sandboxed when the daemon does not offer direct preview", () => {
    render(tab({ ...access, artifactSdk: false }));
    expect(mountAt().sandbox).toBe(HTML_PREVIEW_SANDBOX);
    expect(mountAt().previewID).toBeUndefined();
  });

  it("clears an old load failure when the grant catches up to an edit", () => {
    const page = { ...access, artifactSdk: false, directPreview: true };
    const view = render(tab(page));
    deliver(mountAt().id, { type: "failed" });
    expect(screen.getByTestId("html-view-error")).toBeTruthy();
    view.rerender(tab({ ...page, documentId: "edited" }));
    expect(screen.queryByTestId("html-view-error")).toBeNull();
    expect(mountAt(1).previewID).toBe("edited");
  });

  it("opens a trusted page directly, also after an edit, and goes back to the sandbox when its trust ends", () => {
    const view = render(tab({ ...access, artifactSdk: false, directPreview: true }));
    const first = mountAt();
    expect(first.previewID).toBe("d");
    expect(first.sandbox).toBeUndefined();
    expect(documentBytes).not.toHaveBeenCalled();
    deliver(first.id, { type: "load" });
    expect(messages).toContainEqual(expect.objectContaining({ type: "post", target: origin, data: { type: "cf:ping", seq: 1 } }));
    view.rerender(tab({ ...access, artifactSdk: false, directPreview: true, documentId: "edited" }));
    expect(messages).toContainEqual({ type: "close", id: first.id });
    expect(mountAt(1)).toMatchObject({ previewID: "edited" });
    expect(mountAt(1).sandbox).toBeUndefined();
    view.rerender(tab({ ...access, artifactSdk: false, trusted: false, documentId: "", artifactId: "" }));
    expect(mountAt(2).sandbox).toBe(HTML_PREVIEW_SANDBOX);
    expect(mountAt(2).previewID).toBeUndefined();
  });

  it("hears what a page stored as it went from its view, which closes after the tab, and nothing else of it", () => {
    const view = render(tab({ ...access, artifactSdk: false, directPreview: true }));
    const { id, nonce } = mountAt();
    view.unmount();
    expect(messages).toContainEqual({ type: "close", id });
    const store = { cf: 1, type: "cf:store", id: "w", key: "draft", value: "1", nonce };
    const say = (from: string, data: object) => { deliver(from, { type: "message", origin, json: JSON.stringify(data) }); };
    say(id, { cf: 1, type: "cf:bye", nonce });
    say("another", store);
    expect(received).not.toHaveBeenCalled();
    say(id, store);
    expect(received).toHaveBeenCalledExactlyOnceWith(store, false);
  });

  it("never hands another document the entry's direct view, including a same-grant link", () => {
    render(tab({ ...access, artifactSdk: false, directPreview: true }));
    const direct = mountAt();
    for (const next of ["bad", "https://example.com", origin + "/preview/b/other", origin + "/cf/v1/bridge.js"]) {
      deliver(direct.id, { type: "navigate", url: next });
    }
    expect(messages.filter(m => m.type === "mount")).toHaveLength(1);
    deliver(direct.id, { type: "navigate", url: origin + "/preview/a/other.html" });
    const linked = mountAt(1);
    expect(linked.sandbox).toBe(HTML_PREVIEW_SANDBOX);
    expect(linked.nonce).not.toBe(direct.nonce);
    expect(linked.previewID).toBeUndefined();
    expect(screen.getByRole("button", { name: "Back to original" })).toBeTruthy();
    deliver(linked.id, { type: "failed" });
    expect(screen.getByTestId("html-view-error")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back to original" }));
    expect(mountAt(2).previewID).toBe("d");
    expect(mountAt(2).nonce).not.toBe(direct.nonce);
  });
});

describe("dedicated HTML tabs", () => {
  it("always isolates a file, even with an old opt-out, and retries with a fresh identity", async () => {
    localStorage.setItem("code-foundry.dedicatedHtml", "off");
    render(<HtmlPreview path="/tmp/page.html" name="page.html" text="one" />);
    expect((await screen.findByTestId("file-html-frame")).dataset.nativePage).toBe("blocked");
    expect(screen.queryByRole("switch")).toBeNull();
    const first = mountAt();
    expect(first.sandbox).toBe(HTML_PREVIEW_SANDBOX);
    expect(first.background).toBe("Canvas");
    expect(first.nonce).toBeTruthy();
    expect(document.querySelector("iframe")).toBeNull();
    deliver(first.id, { type: "failed" });
    expect(messages).toContainEqual({ type: "close", id: first.id });
    expect(document.querySelector("iframe")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    const next = mountAt(1);
    expect(next.id).not.toBe(first.id);
    expect(next.nonce).not.toBe(first.nonce);
    deliver(first.id, { type: "failed" });
    deliver(next.id, { type: "load" });
    expect(screen.getByTestId("file-html-frame").dataset.nativePage).toBe("ready");
    expect(document.querySelector("iframe")).toBeNull();
  });

  it("does not start a shell frame while Wails is waiting for the native router", async () => {
    const handlers = { external: {} };
    vi.stubGlobal("webkit", { messageHandlers: handlers });
    const tab = <HtmlPreview path="/tmp/page.html" name="page.html" text="one" />;
    const view = render(tab);
    expect(await screen.findByTestId("html-view-error")).toBeTruthy();
    // findBy can return before the effect that listens for the router has run. A rerender runs it.
    view.rerender(tab);
    expect(document.querySelector("iframe")).toBeNull();
    Object.assign(handlers, { pageViews: { postMessage: (m: Record<string, unknown>) => messages.push(m) } });
    act(() => { window.dispatchEvent(new Event("cf-page-available")); });
    expect(mountAt().sandbox).toBe(HTML_PREVIEW_SANDBOX);
    expect(document.querySelector("iframe")).toBeNull();
  });

  it("keeps the source, origin, nonce and user presence of each page separate", () => {
    const tab = (id: string) => <HtmlFrame bridge={{ kind: "trusted", path: "/p/page.html", thread: id }} name="page.html" testId={id} url={url} onNativeFailure={vi.fn()} />;
    const view = render(<>{tab("a")}{tab("b")}</>);
    const a = mountAt();
    const b = mountAt(1);
    expect(a.sandbox).toBe(THREAD_PAGE_SANDBOX);
    expect(a.background).toBe(activeThemeSlots()["--cf-surface"]);
    deliver(a.id, { type: "ready" });
    deliver(a.id, { type: "load" });
    expect(messages).toContainEqual(expect.objectContaining({ type: "post", id: a.id, target: origin, data: { type: "cf:ping", seq: 1 } }));
    const hello = { cf: 1, type: "cf:hello", nonce: a.nonce };
    const packet = { type: "message", origin, json: JSON.stringify(hello) };
    deliver(b.id, packet, true);
    deliver(a.id, { ...packet, origin: "null" }, true);
    deliver(a.id, { ...packet, json: JSON.stringify({ ...hello, nonce: b.nonce }) }, true);
    expect(received).not.toHaveBeenCalled();
    deliver(a.id, packet, true);
    deliver(a.id, packet);
    expect(received.mock.calls).toEqual([[hello, true], [hello, false]]);
    view.unmount();
    expect(messages).toContainEqual({ type: "close", id: b.id });
    deliver(a.id, packet);
    expect(received).toHaveBeenCalledTimes(2);
  });

  it("reserves modal and drag input for the shell while excluding only a floating control's rectangle", async () => {
    const frame = <HtmlFrame name="page" testId="page" url={url} onNativeFailure={vi.fn()} />;
    const view = render(frame);
    const { id } = mountAt();
    deliver(id, { type: "load" });
    const last = () => messages.filter((m) => m.type === "layout").at(-1);
    await waitFor(() => { expect(last()).toMatchObject({ blocked: false, exclude: [] }); });
    const cover = render(<div data-page-input="cover" />);
    await waitFor(() => { expect(last()).toMatchObject({ blocked: false, exclude: [{ x: 0, y: 0, w: 0, h: 0 }] }); });
    cover.rerender(<div data-page-input="block" />);
    await waitFor(() => { expect(last()).toMatchObject({ blocked: true, exclude: [] }); });
    cover.unmount();
    await waitFor(() => { expect(last()).toMatchObject({ blocked: false, exclude: [] }); });
    const dialog = render(<div role="dialog" />);
    await waitFor(() => { expect(last()).toMatchObject({ blocked: true }); });
    dialog.unmount();
    view.unmount();
    expect(messages.at(-1)).toEqual({ id, type: "close" });
  });

  // A toast slides in, and moves when another stacks on it or one below it goes, by a transform,
  // which neither a mutation nor a resize tells of.
  it("measures a toast again where each move ends or stops short", async () => {
    render(<HtmlFrame name="page" testId="page" url={url} onNativeFailure={vi.fn()} />);
    const { id } = mountAt();
    deliver(id, { type: "load" });
    const last = () => messages.filter((m) => m.type === "layout").at(-1);
    const toast = render(<div data-sonner-toast=""><span>Refreshed</span></div>).container.querySelector("[data-sonner-toast]");
    if (!toast) throw new Error("no toast");
    await waitFor(() => { expect(last()).toMatchObject({ exclude: [{ x: 0, y: 0, w: 0, h: 0 }] }); });
    const at = vi.spyOn(toast, "getBoundingClientRect");
    const moves = [["transitionend", 700], ["transitioncancel", 640], ["animationend", 580], ["animationcancel", 520]] as const;
    for (const [type, y] of moves) {
      at.mockReturnValue(DOMRect.fromRect({ x: 900, y, width: 356, height: 62 }));
      toast.querySelector("span")?.dispatchEvent(new Event(type, { bubbles: true }));
      await waitFor(() => { expect(last()).toMatchObject({ exclude: [{ x: 900, y, w: 356, h: 62 }] }); });
    }
  });
});

describe("the keyboard of a page that something over it took", () => {
  function open() {
    render(<>
      <HtmlFrame url={url} name="page" testId="page" onNativeFailure={() => {}} />
      <button type="button">elsewhere</button>
    </>);
    const { id } = mountAt();
    deliver(id, { type: "ready" });
    deliver(id, { type: "load" });
    return { id, place: screen.getByTestId("page"), elsewhere: screen.getByText("elsewhere") };
  }
  /** What a dialog, a menu and the palette do: each takes the focus, and gives it back once it has closed. */
  async function layer(role = "dialog") {
    const before = document.activeElement as HTMLElement;
    const box = document.body.appendChild(document.createElement("div"));
    box.setAttribute("role", role);
    const field = box.appendChild(document.createElement("input"));
    field.focus();
    await waitFor(() => { expect(layouts().at(-1)?.blocked).toBe(true); });
    return { box, back: () => { before.focus(); } };
  }
  const layouts = () => messages.filter((m) => m.type === "layout");
  const returns = () => messages.filter((m) => m.type === "return").length;
  const frames = () => act(() => new Promise<void>((done) => { requestAnimationFrame(() => { requestAnimationFrame(() => { setTimeout(done); }); }); }));

  it.each(["dialog", "menu"])("goes back into the page after a %s, once the page takes it again", async (role) => {
    const { id, elsewhere } = open();
    elsewhere.focus();
    deliver(id, { type: "enter" });
    // A focus that moves in the app takes the keyboard from the page.
    expect(document.activeElement).toBe(elsewhere);
    const { box, back } = await layer(role);
    back();
    await frames();
    // It is still there, closing. The page would not take it.
    expect(returns()).toBe(0);
    box.remove();
    await waitFor(() => { expect(returns()).toBe(1); });
    const order = messages.filter((m) => m.type === "layout" || m.type === "return");
    expect(order.at(-1)?.type).toBe("return");
    expect(order.at(-2)?.blocked).toBe(false);
  });

  it("goes back where nothing in the app had it before the page", async () => {
    const { id } = open();
    deliver(id, { type: "enter" });
    expect(document.activeElement).toBe(document.body);
    const { box } = await layer();
    box.remove();
    await waitFor(() => { expect(returns()).toBe(1); });
  });

  it("is the page's when its chord is what opened the layer", async () => {
    const { id, place } = open();
    deliver(id, { type: "message", origin: "null", json: JSON.stringify({ type: "cf:chord", key: "Escape", code: "Escape", meta: false, ctrl: false, alt: false, shift: false }) }, true);
    // The chord leaves the keyboard in the page: only what it opens takes it.
    expect(messages.filter((m) => m.type === "shell")).toEqual([]);
    expect(place.contains(document.activeElement) || document.activeElement === document.body).toBe(true);
    const { box, back } = await layer();
    back();
    box.remove();
    await waitFor(() => { expect(returns()).toBe(1); });
  });

  it.each<[string, (id: string, place: HTMLElement) => void]>([
    ["the page never had it", (_id, place) => { place.focus(); }],
    ["the user had left the page with Tab", (id) => { deliver(id, { type: "enter" }); deliver(id, { type: "leave" }); }],
    ["the focus had gone elsewhere in the app", (id) => { deliver(id, { type: "enter" }); screen.getByText("elsewhere").focus(); }],
    ["the user had pressed elsewhere in the app", (id) => { screen.getByText("elsewhere").focus(); deliver(id, { type: "enter" }); fireEvent.pointerDown(screen.getByText("elsewhere")); }],
  ])("stays with the app when %s", async (_why, before) => {
    const { id, place } = open();
    act(() => { before(id, place); });
    const { box, back } = await layer();
    back();
    box.remove();
    await waitFor(() => { expect(layouts().at(-1)?.blocked).toBe(false); });
    await frames();
    expect(returns()).toBe(0);
  });

  it.each<[string, number, (elsewhere: HTMLElement) => void]>([
    ["stays with the app when what was picked in the palette moved it", 0, (elsewhere) => { elsewhere.focus(); }],
    ["goes back when what was picked in the palette moved nothing", 1, () => {}],
  ])("%s", async (_what, times, pick) => {
    const { id, elsewhere } = open();
    deliver(id, { type: "message", origin: "null", json: JSON.stringify({ type: "cf:chord", key: "Escape", code: "Escape", meta: false, ctrl: false, alt: false, shift: false }) }, true);
    const { box } = await layer();
    pick(elsewhere);
    box.remove();
    await waitFor(() => { expect(layouts().at(-1)?.blocked).toBe(false); });
    await frames();
    expect(returns()).toBe(times);
  });
});
