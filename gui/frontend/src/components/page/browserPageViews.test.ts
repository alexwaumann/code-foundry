import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apart, installBrowserPageViews, type BrowserPageViews } from "./browserPageViews";
import { pagePort } from "./pagePort";

/**
 * The shell's half of a page in a plain browser: what it believes of a frame. The relay's half,
 * which needs a browser's trusted events and a frame's own world, is e2e/page-browser.spec.ts's.
 */

type Delivery = { id: string; packet: { type: string; json?: string; reason?: string; url?: string }; present: boolean; press: number; key: boolean; chord: boolean };
const heard: Delivery[] = [];
const hear = (e: Event) => { heard.push((e as CustomEvent<Delivery>).detail); };
const puts: { url: string; body: { document: string; files: unknown } }[] = [];

beforeEach(() => {
  heard.length = 0;
  puts.length = 0;
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    if (init?.method === "PUT") puts.push({ url, body: JSON.parse(init.body as string) as { document: string; files: unknown } });
    return Promise.resolve(new Response(null, { status: init?.method === "PUT" ? 201 : 204 }));
  }));
  delete (window as { webkit?: unknown }).webkit;
  installBrowserPageViews();
  window.addEventListener("cf-page-view", hear);
});

afterEach(() => {
  window.removeEventListener("cf-page-view", hear);
  for (const f of document.querySelectorAll("iframe")) f.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const views = () => pagePort() as BrowserPageViews;

/** Mounts a document as NativePage does, and gives what the frame and its relay have. */
async function mount(id = "d1", srcDoc = '<script src="cf-package://bundle/ui/app.js"></script>') {
  views().postMessage({ type: "mount", id, srcDoc, name: "Page", assets: { "ui/app.js": { mime: "text/javascript", data: "" } }, scheme: "dark", background: "#000" });
  await vi.waitFor(() => { expect(document.querySelector(`iframe[src*="${puts.at(-1)?.url.split("/").at(-1) ?? "-"}"]`)).not.toBeNull(); });
  const frame = document.querySelector("iframe:last-of-type") as HTMLIFrameElement;
  const put = puts.at(-1);
  if (!put) throw new Error("no document was stored");
  const secret = /data-secret="([0-9a-f]+)"/.exec(put.body.document)?.[1] ?? "";
  const from = (data: unknown, source: unknown = frame.contentWindow) => { window.dispatchEvent(new MessageEvent("message", { data, source: source as Window })); };
  const relay = (type: string, fields: object = {}) => { from({ ...fields, cfRelay: secret, type }); };
  return { frame, put, secret, from, relay };
}

const message = (type: string, extra = "") => JSON.stringify({ type, extra });

/**
 * jsdom's window.focus() does nothing. In WebKit it takes the focus from a frame to the document:
 * here it gets there through an element that goes at once.
 */
function focusLikeWebKit() {
  vi.spyOn(window, "focus").mockImplementation(() => {
    if (!(document.activeElement instanceof HTMLIFrameElement)) return;
    const away = document.createElement("button");
    document.body.append(away);
    away.focus();
    away.remove();
  });
}

describe("a page's document in a browser", () => {
  it("is served at an address of its own, sandboxed, without a referrer, with the app's library and its files at the dev server's", async () => {
    const { frame, put } = await mount();
    expect(views()).toMatchObject({ documentsOnly: true, documents: 1 });
    expect(put.url).toMatch(/^\/__cf-pages\/[0-9a-f]{32}$/);
    expect(frame.getAttribute("src")).toBe(`${put.url}/document`);
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(put.body.document).toContain(`src="${location.origin}${put.url}/files/ui/app.js"`);
    expect(put.body.document).not.toContain("cf-package:");
    expect(put.body.files).toEqual({ "ui/app.js": { mime: "text/javascript", data: "" } });
  });

  it("keeps the page's doctype first, so that it is not drawn in quirks mode", async () => {
    const { put } = await mount("d1", "<!doctype html><p>hi</p>");
    expect(put.body.document).toMatch(/^<!doctype html><script data-secret="[0-9a-f]{32}"[^>]*>[^]*<\/script><p>hi<\/p>$/);
  });

  it("hears only its relay: nothing the page posts itself, nor another frame", async () => {
    const { relay, from, secret } = await mount();
    const other = await mount("d2");
    from({ cfRelay: "0".repeat(32), type: "ready" });
    from({ type: "ready" });
    other.from({ cfRelay: secret, type: "ready" });
    expect(heard).toEqual([]);
    relay("ready");
    expect(heard.map((d) => [d.id, d.packet.type])).toEqual([["d1", "ready"]]);
  });

  it("acts for the user only after a press in it, while it has the keyboard, and for input two seconds", async () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const { frame, relay } = await mount();
    const shown = (blocked: boolean) => { views().postMessage({ type: "layout", id: "d1", x: 0, y: 0, w: 100, h: 100, blocked, exclude: [] }); };
    shown(false);
    frame.focus();
    relay("message", { json: message("cf:view:store") });
    relay("input", { pointer: true });
    relay("message", { json: message("cf:view:invoke") });
    relay("message", { json: message("cf:view:store") });
    vi.advanceTimersByTime(2001);
    relay("message", { json: message("cf:view:invoke") });
    relay("message", { json: message("cf:view:store") });
    relay("input", { pointer: false });
    relay("message", { json: message("cf:view:invoke") });
    shown(true);
    relay("message", { json: message("cf:view:store") });
    relay("input", { pointer: true });
    relay("message", { json: message("cf:view:invoke") });
    const messages = heard.filter((d) => d.packet.type === "message");
    expect(messages.map((d) => d.present)).toEqual([false, true, true, false, true, true, false, false]);
    expect(messages[1]?.press).toBeGreaterThan(0);
    // Which came within two seconds of a key press in it, whatever else happened since.
    expect(messages.map((d) => d.key)).toEqual([false, false, false, false, false, true, true, true]);
    expect(heard.filter((d) => d.packet.type === "enter")).toHaveLength(1);
  });

  // As pageHost.js marks them in the window: a read that comes with the press holds it (pageGesture.ts).
  // A message the window does not mark has no press, also while the page is present.
  it("gives a read and a fetch the press only within two seconds of input, as an action, and a watch none", async () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const { frame, relay } = await mount();
    views().postMessage({ type: "layout", id: "d1", x: 0, y: 0, w: 100, h: 100, blocked: false, exclude: [] });
    frame.focus();
    relay("input", { pointer: true });
    for (const type of ["cf:view:read", "cf:view:fetch", "cf:view:watchResources"]) relay("message", { json: message(type) });
    vi.advanceTimersByTime(2001);
    for (const type of ["cf:view:read", "cf:view:fetch", "cf:view:watchResources"]) relay("message", { json: message(type) });
    const messages = heard.filter((d) => d.packet.type === "message");
    expect(messages.map((d) => d.present)).toEqual([true, true, true, false, false, true]);
    expect(messages.map((d) => d.press > 0)).toEqual([true, true, false, false, false, false]);
  });

  it("gives a read ahead the press only when the relay saw it sent as the pointer pressed", async () => {
    const { frame, relay } = await mount();
    views().postMessage({ type: "layout", id: "d1", x: 0, y: 0, w: 100, h: 100, blocked: false, exclude: [] });
    frame.focus();
    relay("input", { pointer: true });
    relay("message", { json: message("cf:view:prefetch"), pressed: true });
    // A hover's or an effect's, which the relay does not mark; and the mark counts on a read ahead only.
    relay("message", { json: message("cf:view:prefetch") });
    relay("message", { json: message("cf:view:watchResources"), pressed: true });
    const messages = heard.filter((d) => d.packet.type === "message");
    expect(messages.map((d) => d.press > 0)).toEqual([true, false, false]);
  });

  it("is left by a press in the shell, and needs another in it", async () => {
    const { frame, relay } = await mount();
    views().postMessage({ type: "layout", id: "d1", x: 0, y: 0, w: 100, h: 100, blocked: false, exclude: [] });
    frame.focus();
    relay("input", { pointer: true });
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    relay("message", { json: message("cf:view:store") });
    expect(heard.filter((d) => d.packet.type === "message").map((d) => d.present)).toEqual([false]);
  });

  it("takes the keyboard from its slot only right after Tab in the shell", async () => {
    const { frame } = await mount();
    views().postMessage({ type: "layout", id: "d1", x: 0, y: 0, w: 100, h: 100, blocked: false, exclude: [] });
    views().postMessage({ type: "focus", id: "d1" });
    expect(document.activeElement).not.toBe(frame);
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true }));
    views().postMessage({ type: "focus", id: "d1" });
    expect(document.activeElement).toBe(frame);
    expect(heard.map((d) => d.packet.type)).toEqual(["enter"]);
  });

  it("takes the keyboard the shell gives it, as the user's, while nothing blocks it", async () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const { frame, relay } = await mount();
    const shown = (blocked: boolean) => { views().postMessage({ type: "layout", id: "d1", x: 0, y: 0, w: 100, h: 100, blocked, exclude: [] }); };
    shown(true);
    views().postMessage({ type: "return", id: "d1" });
    expect(document.activeElement).not.toBe(frame);
    shown(false);
    views().postMessage({ type: "return", id: "d1" });
    expect(document.activeElement).toBe(frame);
    // A chord typed there is the user's, as after a press in it; the shell is told of no press.
    relay("input", { pointer: false });
    relay("message", { json: message("cf:chord") });
    expect(heard.filter((d) => d.packet.type === "message").map((d) => d.present)).toEqual([true]);
    expect(heard.filter((d) => d.packet.type === "enter")).toHaveLength(0);
  });

  it("runs a chord as the user's only when the relay saw it pressed, a key went to the page within a second, and it has the keyboard", async () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const { relay } = await mount();
    const shown = (blocked: boolean) => { views().postMessage({ type: "layout", id: "d1", x: 0, y: 0, w: 100, h: 100, blocked, exclude: [] }); };
    shown(false);
    views().postMessage({ type: "return", id: "d1" });
    const chords = () => heard.filter((d) => d.packet.type === "message").map((d) => d.chord);
    relay("input", { pointer: false });
    relay("message", { json: message("cf:chord"), chord: true });
    // The relay's word counts for a chord only, and only when it gives it.
    relay("message", { json: message("cf:chord") });
    relay("message", { json: message("cf:view:invoke"), chord: true });
    vi.advanceTimersByTime(1001);
    relay("message", { json: message("cf:chord"), chord: true });
    relay("input", { pointer: false });
    shown(true);
    relay("message", { json: message("cf:chord"), chord: true });
    expect(chords()).toEqual([true, false, false, false, false]);
  });

  it("tells of cmd held in it only while it has the keyboard, and always of what ends that", async () => {
    const { relay } = await mount();
    const shown = (blocked: boolean) => { views().postMessage({ type: "layout", id: "d1", x: 0, y: 0, w: 100, h: 100, blocked, exclude: [] }); };
    const holds = () => heard.filter((d) => d.packet.type === "hold").map((d) => (d.packet as { cmd?: boolean }).cmd);
    shown(false);
    relay("hold", { cmd: true });
    views().postMessage({ type: "return", id: "d1" });
    relay("hold", { cmd: true });
    relay("hold", { cmd: false });
    shown(true);
    relay("hold", { cmd: true });
    relay("hold", { cmd: false });
    expect(holds()).toEqual([false, true, false, false, false]);
  });

  it("tells the page when the keyboard went elsewhere in the app, and not when it went to another app", async () => {
    const one = await mount("d1");
    const two = await mount("d2");
    for (const id of ["d1", "d2"]) views().postMessage({ type: "layout", id, x: 0, y: 0, w: 100, h: 100, blocked: false, exclude: [] });
    const told = (frame: HTMLIFrameElement) => {
      const spy = vi.spyOn(frame.contentWindow as Window, "postMessage");
      return () => spy.mock.calls.filter(([packet]) => (packet as { cfHost?: string }).cfHost === "left").length;
    };
    const oneLeft = told(one.frame);
    const twoLeft = told(two.frame);
    const field = document.createElement("input");
    document.body.append(field);
    // WebKit: the shell's window loses the focus as a frame takes it, and has it again as it comes back.
    const into = (frame: HTMLIFrameElement) => {
      frame.focus();
      window.dispatchEvent(new FocusEvent("blur"));
    };
    const backTo = (el: HTMLElement) => {
      el.focus();
      window.dispatchEvent(new FocusEvent("focus"));
    };
    into(one.frame);
    backTo(field);
    expect(oneLeft()).toBe(1);
    // Another app took the keyboard from the page and gave it back: the frame is still the shell's focus.
    into(one.frame);
    window.dispatchEvent(new FocusEvent("focus"));
    expect(oneLeft()).toBe(1);
    // A press in another page, which the shell's window does not hear.
    two.frame.focus();
    two.relay("input", { pointer: true });
    expect([oneLeft(), twoLeft()]).toEqual([2, 0]);
    field.remove();
  });

  it("is left once it goes behind a tab or under a layer, so the page in front can take the keyboard", async () => {
    focusLikeWebKit();
    const one = await mount("d1");
    const two = await mount("d2");
    const lay = (id: string, w: number, blocked = false) => { views().postMessage({ type: "layout", id, x: 0, y: 0, w, h: w, blocked, exclude: [] }); };
    const present = () => heard.filter((d) => d.packet.type === "message").map((d) => [d.id, d.present]);
    lay("d1", 100);
    lay("d2", 0);
    one.frame.focus();
    one.relay("input", { pointer: true });
    // A chord in d1 brings d2's tab to the front: no press in the shell said so.
    lay("d1", 0);
    lay("d2", 100);
    expect(document.activeElement).not.toBe(one.frame);
    views().postMessage({ type: "return", id: "d2" });
    expect(document.activeElement).toBe(two.frame);
    two.relay("input", { pointer: false });
    two.relay("message", { json: message("cf:chord") });
    // d1 in front again is not entered until the user goes into it.
    lay("d2", 0);
    lay("d1", 100);
    one.relay("message", { json: message("cf:chord") });
    expect(present()).toEqual([["d2", true], ["d1", false]]);
  });

  it("is left under a dialog, and entered again when the shell gives it back the keyboard", async () => {
    focusLikeWebKit();
    const { frame, relay } = await mount();
    const lay = (blocked: boolean) => { views().postMessage({ type: "layout", id: "d1", x: 0, y: 0, w: 100, h: 100, blocked, exclude: [] }); };
    lay(false);
    frame.focus();
    relay("input", { pointer: true });
    lay(true);
    expect(document.activeElement).not.toBe(frame);
    lay(false);
    // The dialog gave the focus back to the frame as it closed: it is the shell's return that enters
    // it. A key pressed before that is no input of a page that was left.
    frame.focus();
    relay("input", { pointer: false });
    relay("message", { json: message("cf:chord") });
    views().postMessage({ type: "return", id: "d1" });
    relay("input", { pointer: false });
    relay("message", { json: message("cf:chord") });
    expect(heard.filter((d) => d.packet.type === "message").map((d) => d.present)).toEqual([false, true]);
  });

  it("gives the keyboard back to the dialog over it when the page takes it with a focus() of its own", async () => {
    focusLikeWebKit();
    const { frame } = await mount();
    const lay = (blocked: boolean) => { views().postMessage({ type: "layout", id: "d1", x: 0, y: 0, w: 100, h: 100, blocked, exclude: [] }); };
    const field = document.createElement("input");
    document.body.append(field);
    const tick = () => new Promise((done) => { setTimeout(done, 0); });
    // The page's menu closes and gives its button the focus: in WebKit the frame takes it, and the
    // shell's window loses it.
    const into = () => {
      frame.focus();
      window.dispatchEvent(new FocusEvent("blur"));
    };
    lay(true);
    field.focus();
    into();
    await tick();
    expect(document.activeElement).toBe(field);
    // Under nothing by the time it would go back: the page keeps it.
    field.focus();
    into();
    lay(false);
    await tick();
    expect(document.activeElement).toBe(frame);
    field.remove();
  });

  it("drops a message that is too long for its type, or is not one", async () => {
    const { relay } = await mount();
    relay("message", { json: message("cf:view:store", "x".repeat(16 * 1024)) });
    relay("message", { json: "[1]" });
    relay("message", { json: "{" });
    relay("message", { json: message("cf:view:invoke", "x".repeat(16 * 1024)) });
    expect(heard.map((d) => JSON.parse(d.packet.json ?? "{}") as { type: string }).map((m) => m.type)).toEqual(["cf:view:invoke"]);
  });

  it("tells of a missing file of its own package only, by the window's address", async () => {
    const { relay, put } = await mount();
    relay("missing", { url: `${location.origin}${put.url}/files/ui/gone.js` });
    relay("missing", { url: "http://elsewhere.test/x.js" });
    expect(heard.map((d) => d.packet)).toEqual([{ type: "missing", url: "cf-package://bundle/ui/gone.js" }]);
  });

  it("fails once the page leaves its document, as the window lets it load that one only", async () => {
    const { frame } = await mount();
    frame.dispatchEvent(new Event("load"));
    expect(heard).toEqual([]);
    frame.dispatchEvent(new Event("load"));
    expect(heard.map((d) => d.packet)).toEqual([{ type: "failed", reason: "The page left its document" }]);
    expect(frame.isConnected).toBe(false);
  });

  it("ends the documents on screen as a crash does, for a test, and leaves the others", async () => {
    const shown = await mount("d1");
    const behind = await mount("d2");
    views().postMessage({ type: "layout", id: "d1", x: 0, y: 0, w: 100, h: 100, blocked: false, exclude: [] });
    views().crash();
    expect(heard.map((d) => [d.id, d.packet])).toEqual([["d1", { type: "failed", reason: "The page's process ended" }]]);
    expect(shown.frame.isConnected).toBe(false);
    expect(behind.frame.isConnected).toBe(true);
  });

  it("is under the shell while blocked, so the shell's layers are over it, and keeps the pixels of what floats over it", async () => {
    const { frame } = await mount();
    views().postMessage({ type: "layout", id: "d1", x: 10, y: 20, w: 300, h: 200, blocked: true, exclude: [] });
    expect([frame.style.zIndex, frame.style.pointerEvents, frame.style.width]).toEqual(["-1", "none", "300px"]);
    views().postMessage({ type: "layout", id: "d1", x: 10, y: 20, w: 300, h: 200, blocked: false, exclude: [{ x: 210, y: 170, w: 90, h: 40 }] });
    expect([frame.style.zIndex, frame.style.pointerEvents]).toEqual(["2147483000", "auto"]);
    expect(frame.style.clipPath).toContain("M200 150h90v40h-90Z");
  });

  it("keeps the pixels of toasts stacked over each other whole: the clip's holes do not overlap", () => {
    const front = { x: 0, y: 20, w: 100, h: 40 };
    const behind = { x: 5, y: 10, w: 90, h: 30 };
    expect(apart([front, behind])).toEqual([
      { x: 5, y: 10, w: 90, h: 10 },
      { x: 0, y: 20, w: 100, h: 20 },
      { x: 0, y: 40, w: 100, h: 20 },
    ]);
    // Side by side in a band they stay two; touching, one.
    expect(apart([{ x: 0, y: 0, w: 10, h: 10 }, { x: 20, y: 0, w: 10, h: 10 }, { x: 30, y: 0, w: 5, h: 10 }])).toEqual([
      { x: 0, y: 0, w: 10, h: 10 },
      { x: 20, y: 0, w: 15, h: 10 },
    ]);
  });

  it("lies over the shell's dim while its own dialog is on top, and under one of the app's questions", async () => {
    const { frame } = await mount();
    const blocked = { type: "layout", id: "d1", x: 10, y: 20, w: 300, h: 200, blocked: true };
    views().postMessage(blocked);
    // The shell expects the page's dialog: it is open at once, as the page opens its own frame for it.
    views().postMessage({ type: "dialog-expect", id: "d1", key: "k1" });
    expect(heard.at(-1)).toMatchObject({ id: "d1", packet: { type: "dialog-opened", key: "k1" } });
    // Its layer is on top: the page takes input, over the shell's layer that blocks it.
    views().postMessage({ type: "dialog-layout", id: "d1", key: "k1", top: true });
    expect([frame.style.zIndex, frame.style.pointerEvents]).toEqual(["2147483000", "auto"]);
    views().postMessage(blocked);
    expect(frame.style.zIndex).toBe("2147483000");
    // One of the app's questions came over it.
    views().postMessage({ type: "dialog-layout", id: "d1", key: "k1", top: false });
    expect([frame.style.zIndex, frame.style.pointerEvents]).toEqual(["-1", "none"]);
    views().postMessage({ type: "dialog-layout", id: "d1", key: "k1", top: true });
    // Closed on top, it leaves the page as it is, with the keyboard, until the shell lays it out.
    views().postMessage({ type: "dialog-close", id: "d1", key: "k1" });
    expect(frame.style.zIndex).toBe("2147483000");
    views().postMessage(blocked);
    expect(frame.style.zIndex).toBe("-1");
    // At most three, as in the window.
    for (const key of ["a", "b", "c", "d"]) views().postMessage({ type: "dialog-expect", id: "d1", key });
    expect(heard.filter((h) => h.packet.type === "dialog-opened").map((h) => (h.packet as { key?: string }).key)).toEqual(["k1", "a", "b", "c"]);
  });

  it("tells of Escape in it while its dialog on top has the keyboard, as the window does, for the shell to count", async () => {
    const { frame, relay } = await mount();
    const escapes = () => heard.filter((h) => h.packet.type === "dialog-escape").map((h) => (h.packet as { key?: string }).key);
    views().postMessage({ type: "layout", id: "d1", x: 0, y: 0, w: 100, h: 100, blocked: true });
    frame.focus();
    relay("escape");
    expect(escapes()).toEqual([]);
    views().postMessage({ type: "dialog-expect", id: "d1", key: "k1" });
    views().postMessage({ type: "dialog-layout", id: "d1", key: "k1", top: true });
    views().postMessage({ type: "dialog-expect", id: "d1", key: "k2" });
    views().postMessage({ type: "dialog-layout", id: "d1", key: "k2", top: true });
    relay("escape");
    expect(escapes()).toEqual(["k2"]);
    // Under one of the app's questions the keyboard is the app's, which hears Escape itself.
    views().postMessage({ type: "dialog-layout", id: "d1", key: "k2", top: false });
    views().postMessage({ type: "dialog-layout", id: "d1", key: "k1", top: false });
    relay("escape");
    expect(escapes()).toEqual(["k2"]);
  });

  it("is not drawn at an address: that stays in its own frame", async () => {
    views().postMessage({ type: "mount", id: "a1", src: "http://127.0.0.1:1/x.html", sandbox: "allow-scripts" });
    await vi.waitFor(() => { expect(heard.map((d) => d.packet.type)).toEqual(["failed"]); });
    expect(puts).toEqual([]);
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it("is forgotten by the dev server once it was stored, though closed before", async () => {
    let stored: (res: Response) => void = () => {};
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
      calls.push(`${String(init?.method)} ${url}`);
      return init?.method === "PUT" ? new Promise<Response>((resolve) => { stored = resolve; }) : Promise.resolve(new Response(null, { status: 204 }));
    }));
    views().postMessage({ type: "mount", id: "d1", srcDoc: "<p>hi</p>", name: "Page" });
    views().postMessage({ type: "close", id: "d1" });
    await Promise.resolve();
    expect(calls).toEqual([expect.stringMatching(/^PUT /)]);
    stored(new Response(null, { status: 201 }));
    await vi.waitFor(() => { expect(calls).toEqual([expect.stringMatching(/^PUT /), calls[0]?.replace("PUT", "DELETE")]); });
    expect(document.querySelector("iframe")).toBeNull();
  });
});
