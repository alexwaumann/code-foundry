import { describe, expect, it, vi } from "vitest";
import { pageClient } from "./pageCalls";
import { testPageChannel } from "./testPageChannel";

/** The windows of a plugin page's dialogs, as its client opens them (pageClient.js, pagelib/dialog.tsx). */

type Opened = { ok: true; key: string; window: Window } | { ok: false; code: "refused" | "no-window"; error: string };
interface DialogWindows {
  open(on: { request: (reason: string) => void; gone: () => void }): Promise<Opened>;
  drawn(key: string): void;
  close(key: string): void;
}

function page({ artifact = false } = {}) {
  const channel = testPageChannel();
  const opened = { document: {} } as unknown as Window;
  const win = { postMessage: vi.fn(), open: vi.fn(() => opened) } as unknown as { cfView: { dialogWindows?: DialogWindows }; open: ReturnType<typeof vi.fn> };
  const script = document.createElement("script");
  if (artifact) script.setAttribute("data-artifact", "");
  const doc = Object.defineProperties(document.implementation.createHTMLDocument(), {
    currentScript: { value: script }, fonts: { value: { ready: new Promise(() => undefined) } },
  });
  // oxlint-disable-next-line typescript/no-implied-eval
  const run = new Function("window", "MessageChannel", "document", "addEventListener", pageClient) as (...globals: unknown[]) => void;
  run(win, channel.Channel, doc, () => {});
  channel.receive("snapshot", { instance: "demo", version: 1, theme: {}, scheme: "dark", reads: [], commands: [], actions: [] });
  const said = () => channel.post.mock.calls.map(([m]) => m as Record<string, unknown>).filter((m) => m.type === "cf:view:window");
  const answer = (fields: object) => { channel.receive("window", fields); };
  const api = win.cfView.dialogWindows;
  return { api: api ?? ({} as DialogWindows), has: api !== undefined, win, opened, said, answer };
}

const hooks = () => ({ request: vi.fn<(reason: string) => void>(), gone: vi.fn<() => void>() });

describe("a plugin page's dialog windows", () => {
  it("asks the app first, and opens its window only once the app said yes", async () => {
    const { api, win, opened, said, answer } = page();
    const on = hooks();
    const result = api.open(on);
    const [ask] = said();
    expect(ask).toMatchObject({ op: "open", key: expect.any(String) as string });
    expect(win.open).not.toHaveBeenCalled();
    answer({ key: ask?.key, op: "ready", ok: true });
    await expect(result).resolves.toEqual({ ok: true, key: ask?.key, window: opened });
    expect(win.open).toHaveBeenCalledExactlyOnceWith("about:blank", "_blank");
    api.drawn(ask?.key as string);
    expect(said().at(-1)).toMatchObject({ op: "drawn", key: ask?.key });
    answer({ key: ask?.key, op: "request", reason: "outside" });
    expect(on.request).toHaveBeenCalledExactlyOnceWith("outside");
    api.close(ask?.key as string);
    expect(said().at(-1)).toMatchObject({ op: "close", key: ask?.key });
    // Closed, it hears nothing more.
    answer({ key: ask?.key, op: "gone" });
    expect(on.gone).not.toHaveBeenCalled();
  });

  it("answers each question the app asks of its dialog, after its hook ran, even one that threw", async () => {
    const { api, said, answer } = page();
    const on = hooks();
    on.request.mockImplementationOnce(() => { throw new Error("the page's own bug"); });
    const result = api.open(on);
    const key = said()[0]?.key;
    answer({ key, op: "ready", ok: true });
    await result;
    expect(() => { answer({ key, op: "request", reason: "escape", n: 4 }); }).toThrow("the page's own bug");
    answer({ key, op: "probe", n: 5 });
    expect(on.request).toHaveBeenCalledOnce();
    expect(said().filter((m) => m.op === "answer")).toEqual([
      { type: "cf:view:window", op: "answer", key, n: 4 },
      { type: "cf:view:window", op: "answer", key, n: 5 },
    ]);
  });

  it("says why the app refused, and opens nothing", async () => {
    const { api, win, said, answer } = page();
    const result = api.open(hooks());
    answer({ key: said()[0]?.key, op: "ready", ok: false, error: "the page is not on screen" });
    await expect(result).resolves.toEqual({ ok: false, code: "refused", error: "the page is not on screen" });
    expect(win.open).not.toHaveBeenCalled();
  });

  it("opens no window in a browser, where the dialog is drawn in the page, over its pane", async () => {
    const { api, win, said, answer } = page();
    const on = hooks();
    const result = api.open(on);
    const key = said()[0]?.key;
    answer({ key, op: "ready", ok: true, inPane: true });
    await expect(result).resolves.toEqual({ ok: true, key, window: null });
    expect(win.open).not.toHaveBeenCalled();
    answer({ key, op: "gone" });
    expect(on.gone).toHaveBeenCalledOnce();
  });

  it("is not there in an artifact", () => {
    expect([page().has, page({ artifact: true }).has]).toEqual([true, false]);
  });
});
