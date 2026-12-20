import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandView } from "@/api/command";
import type { PageCheckTap } from "@/lib/pageCheck";
import { ShellPaneContext } from "@/shell/paneContext";
import { useCommandsStore } from "@/stores/commands";
import { resetLayout } from "@/stores/layout";
import { layoutOf, pane, row, seedLayout, space, tab } from "@/test/shellLayout";

/*
 * The app's chords pressed in a page frame (docs/notes/page-frame-keys.md): what HtmlFrame
 * replays on its iframe of the `cf:chord` messages its page posts, and the pane focus on entry.
 */

vi.mock("@/stores/bridgeHost", () => ({
  createBridgeHost: () => ({ loaded: () => {}, receive: () => {}, dispose: () => {} }),
}));
/** Whether the user is in the frame, and the frame's onEnter (lib/frameAttention). */
const user = vi.hoisted(() => ({ present: true, enter: undefined as (() => void) | undefined }));
vi.mock("@/lib/frameAttention", () => ({
  watchFrameAttention: (_frame: unknown, onEnter?: () => void) => {
    user.enter = onEnter;
    return { present: () => user.present, stop: () => {} };
  },
}));
vi.mock("@/stores/fileStamps", () => ({ fileWatcher: { watch: () => () => {}, check: () => {} } }));
const focused = vi.hoisted(() => [] as string[]);
vi.mock("@/shell/commands", async (orig) => ({
  ...(await orig<typeof import("@/shell/commands")>()),
  focusPaneNow: (id: string) => {
    focused.push(id);
    return Promise.resolve(true);
  },
}));
const { CHORD_GAP_MS, HtmlFrame } = await import("./HtmlFrame");

const URL_ = "http://127.0.0.1:4100/preview/g1/page.html";
const PAGES = "http://127.0.0.1:4100";

function cmd(name: string, ...keybindings: string[]): CommandView {
  return { name, title: name, description: "", category: "X", args: [], keybindings, available: true };
}

/** A key-down message as frame.js posts it. */
const chord = (key: string, code: string, mods: { meta?: boolean; ctrl?: boolean; shift?: boolean } = {}) => ({
  type: "cf:chord",
  key,
  code,
  meta: mods.meta ?? false,
  ctrl: mods.ctrl ?? false,
  alt: false,
  shift: mods.shift ?? false,
});

async function seed(focus: string) {
  await seedLayout(layoutOf([space(row("r", [pane("p-1", [tab("t-1", "file")]), pane("p-2", [tab("t-2", "thread", "th-2")])]), focus, { id: "sp-1" })]));
}

const noop = () => {};
const quietCheck: PageCheckTap = { loaded: noop, fail: noop, note: noop, resize: noop, problem: noop, busy: noop, call: noop, stored: noop, attach: () => noop };

/** Mounts a frame (in pane `paneId`, or in none), recording the key-downs replayed on its iframe. */
function mount(opts: { paneId?: string | null; onKey?: (k: "Escape") => void; check?: PageCheckTap } = {}) {
  const paneId = opts.paneId === undefined ? "p-1" : opts.paneId;
  const el = <HtmlFrame url={URL_} name="page.html" bridge={{ kind: "trusted", path: "/p/page.html", thread: "t-1" }} testId="frame" onKey={opts.onKey} check={opts.check} />;
  render(paneId === null ? el : <ShellPaneContext.Provider value={{ paneId, focused: true }}>{el}</ShellPaneContext.Provider>);
  const frame = () => screen.getByTestId<HTMLIFrameElement>("frame");
  const keys: string[] = [];
  frame().addEventListener("keydown", (e) => {
    keys.push(`${e.metaKey ? "cmd+" : ""}${e.ctrlKey ? "ctrl+" : ""}${e.shiftKey ? "shift+" : ""}${e.key}`);
  });
  const nonce = /[?&]cf-nonce=([0-9a-f]+)$/.exec(frame().getAttribute("src") ?? "")?.[1] ?? "";
  const send = (data: unknown, o: { origin?: string; source?: MessageEventSource | null } = {}) => {
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data, origin: o.origin ?? PAGES, source: o.source === undefined ? frame().contentWindow : o.source }));
    });
  };
  return { frame, keys, nonce, send };
}

beforeEach(async () => {
  vi.useFakeTimers();
  user.present = true;
  user.enter = undefined;
  focused.length = 0;
  useCommandsStore.setState({ commands: [cmd("tab.close", "cmd+w"), cmd("view.back", "cmd+["), cmd("thread.archive", "cmd+shift+a"), cmd("pane.close", "cmd+shift+w")] });
  await seed("p-1");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useCommandsStore.setState({ commands: [] });
  resetLayout();
});

const wait = () => {
  vi.advanceTimersByTime(CHORD_GAP_MS);
};

describe("HtmlFrame: the app's chords from its page", () => {
  it("replays an allowed chord from its own page as one key-down on the iframe", () => {
    const f = mount();
    f.send(chord("k", "KeyK", { meta: true }));
    wait();
    f.send(chord("[", "BracketLeft", { meta: true }));
    wait();
    f.send(chord("w", "KeyW", { meta: true }));
    expect(f.keys).toEqual(["cmd+k", "cmd+[", "cmd+w"]);
  });

  it("replays nothing from another window or origin, while the user is not in the frame, or during a page check", () => {
    const f = mount();
    f.send(chord("k", "KeyK", { meta: true }), { source: window });
    f.send(chord("k", "KeyK", { meta: true }), { origin: "https://example.com" });
    user.present = false;
    f.send(chord("k", "KeyK", { meta: true }));
    expect(f.keys).toEqual([]);
    cleanup();
    user.present = true;
    const checked = mount({ check: quietCheck });
    checked.send(chord("k", "KeyK", { meta: true }));
    expect(checked.keys).toEqual([]);
  });

  it("refuses a chord whose command a page may not run: archive, close a pane, an unbound chord, zoom", () => {
    const f = mount();
    for (const c of [chord("a", "KeyA", { meta: true, shift: true }), chord("w", "KeyW", { meta: true, shift: true }), chord("e", "KeyE", { meta: true }), chord("=", "Equal", { meta: true })]) {
      f.send(c);
      wait();
    }
    expect(f.keys).toEqual([]);
  });

  it("refuses a malformed chord", () => {
    const f = mount();
    f.send({ ...chord("k", "KeyK", { meta: true }), meta: "true" });
    f.send({ ...chord("k", "KeyK", { meta: true }), key: "k".repeat(40) });
    expect(f.keys).toEqual([]);
  });

  it("takes at most one chord per CHORD_GAP_MS", () => {
    const f = mount();
    f.send(chord("b", "KeyB", { meta: true }));
    f.send(chord("b", "KeyB", { meta: true }));
    vi.advanceTimersByTime(CHORD_GAP_MS - 1);
    f.send(chord("b", "KeyB", { meta: true }));
    vi.advanceTimersByTime(1);
    f.send(chord("b", "KeyB", { meta: true }));
    expect(f.keys).toEqual(["cmd+b", "cmd+b"]);
  });

  it("closes the tab only from the focused pane", async () => {
    await seed("p-2");
    const f = mount();
    f.send(chord("w", "KeyW", { meta: true }));
    expect(f.keys).toEqual([]);
  });

  it("gives a frame in no pane Escape only", () => {
    const f = mount({ paneId: null });
    f.send(chord("k", "KeyK", { meta: true }));
    wait();
    f.send(chord("Escape", "Escape"));
    expect(f.keys).toEqual(["Escape"]);
  });

  it("hands Escape to onKey when the host gave one (the lightbox), from the frame script or the bridge, and replays it otherwise", () => {
    const heard: string[] = [];
    const box = mount({ paneId: null, onKey: (k) => heard.push(k) });
    box.send(chord("Escape", "Escape"));
    wait();
    box.send({ type: "cf:key", key: "Escape", cf: 1, nonce: box.nonce });
    expect(heard).toEqual(["Escape", "Escape"]);
    expect(box.keys).toEqual([]);
    cleanup();
    const f = mount();
    f.send({ type: "cf:key", key: "Escape", cf: 1, nonce: f.nonce });
    wait();
    f.send({ type: "cf:key", key: "Escape", cf: 1, nonce: "0".repeat(32) });
    expect(f.keys).toEqual(["Escape"]);
  });
});

describe("HtmlFrame: the user entering the frame focuses its pane", () => {
  it("focuses a pane without the focus, and not one that has it", async () => {
    mount({ paneId: "p-2" });
    act(() => user.enter?.());
    expect(focused).toEqual(["p-2"]);
    cleanup();
    focused.length = 0;
    await seed("p-1");
    mount({ paneId: "p-1" });
    act(() => user.enter?.());
    expect(focused).toEqual([]);
  });

  it("focuses nothing for a frame in no pane", () => {
    mount({ paneId: null });
    act(() => user.enter?.());
    expect(focused).toEqual([]);
  });

  it("focuses its pane before it replays a chord", async () => {
    await seed("p-2");
    const f = mount({ paneId: "p-1" });
    f.send(chord("k", "KeyK", { meta: true }));
    expect(focused).toEqual(["p-1"]);
    expect(f.keys).toEqual(["cmd+k"]);
  });
});
