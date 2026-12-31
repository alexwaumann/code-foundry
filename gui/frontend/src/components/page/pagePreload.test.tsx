import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NativePage, type PageHandle } from "./NativePage";
import { usePluginSurfacesStore } from "@/stores/pluginSurfaces";
import type { SurfaceEntry } from "@/stores/pluginSurfaces";
import { documentSource } from "@/components/plugin/documentSource";
import { AFTER_REPLY_MS, dropPreload, LIFETIME_MS, preloadAnswered, preloadFor, PRIMES_MS, takePreloaded, takePrimes } from "./pagePreload";

let chosen: { plugin: string; id: string } | null = { plugin: "prs", id: "detail" };
vi.mock("@/stores/pluginViews", () => ({
  getViewChoice: () => ({}),
  pageSurface: () => chosen,
}));
vi.mock("./spareDocument", () => ({ takeSpare: () => undefined, spareBusy: () => {} }));
/** The package part that the window loaded ahead, by plugin (packageAhead.ts). */
const ahead: Record<string, { srcDoc: string; session: string; assets: Record<string, { mime: string; data: string }> }> = {};
const staleAhead = vi.fn();
vi.mock("./packageAhead", () => ({ aheadSource: (s: { plugin: string }) => ahead[s.plugin] ?? null, staleAhead: (s: string) => { staleAhead(s); } }));

const packets: Record<string, unknown>[] = [];
const port = { postMessage: (p: Record<string, unknown>) => { packets.push(p); } };
const mounts = () => packets.filter((p) => p.type === "mount");
const closes = () => packets.filter((p) => p.type === "close").map((p) => p.id);

const html = "<div id=root></div>";
const srcDoc = documentSource(html, { entry: "ui/index.html" });

function entry(surface: string, session = "pkg-1", over: Partial<SurfaceEntry> = {}): SurfaceEntry {
  return {
    plugin: "prs", surface, instance: `prs/${surface}/x`, phase: "live", message: "", pluginState: "running", version: 3,
    page: { key: "ui/index.html", title: "Queue", html, actions: [], details: {}, preferencesId: "bind-secret",
      model: { secret: "the queue's model" },
      bundle: { entry: "ui/index.html", assets: { "lib/app.js": { mime: "text/javascript", data: "" } }, packageSession: session } },
    error: null, notShown: false, neverShown: false, away: false, opened: { version: 3, preferencesId: "bind-secret" }, ...over,
  } as SurfaceEntry;
}

function say(id: string, packet: Record<string, unknown>) {
  window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id, packet } }));
}

beforeEach(() => {
  packets.length = 0;
  chosen = { plugin: "prs", id: "detail" };
  vi.stubGlobal("webkit", { messageHandlers: { pageViews: port } });
  usePluginSurfacesStore.setState({ watches: { "queue\u0000t-1": entry("queue") } });
  ahead.prs = { srcDoc, session: "pkg-1", assets: { "lib/app.js": { mime: "text/javascript", data: "" } } };
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  dropPreload();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a page document loaded at the press", () => {
  it("is the package's entry and files, and nothing of a tab, target, thread or model", () => {
    usePluginSurfacesStore.setState({ watches: {} });
    preloadFor("pr.get");
    const [mount] = mounts();
    expect(mount).toEqual({
      type: "mount", id: expect.any(String) as string, srcDoc, name: "", assets: { "lib/app.js": { mime: "text/javascript", data: "" } },
      packageSession: "pkg-1", fullscreen: true, dialogs: true, scheme: expect.any(String) as string, background: expect.any(String) as string,
    });
    expect(JSON.stringify(mount)).not.toMatch(/bind-secret|t-1|the queue's model|prs\/queue/);
  });

  it("is nothing while a page of the view's own surface is open: that one's document goes on, and nothing gains", () => {
    usePluginSurfacesStore.setState({ watches: { "queue\u0000t-1": entry("queue"), "detail\u0000t-2": entry("detail") } });
    preloadFor("pr.get");
    expect(mounts()).toEqual([]);
  });

  it("is nothing while the app's own view draws pull requests, or the window has no document of it ahead", () => {
    chosen = null;
    preloadFor("pr.get");
    chosen = { plugin: "other", id: "detail" };
    preloadFor("pr.open");
    preloadFor("thread.list");
    expect(mounts()).toEqual([]);
  });

  it("passes on to its tab only what is no call; what it asked before goes unanswered", () => {
    preloadFor("pr.get");
    const id = mounts()[0]?.id as string;
    say(id, { type: "ready" });
    say(id, { type: "message", json: JSON.stringify({ type: "cf:view:invoke", id: 1, command: "pr.merge", args: {} }) });
    say(id, { type: "message", json: JSON.stringify({ type: "cf:view:read", id: 2, command: "pr.get", args: {} }) });
    say(id, { type: "message", json: JSON.stringify({ type: "cf:view:watchResources", watches: [] }) });
    say(id, { type: "message", json: JSON.stringify({ type: "cf:view:ready" }) });
    say(id, { type: "load" });
    const doc = takePreloaded(srcDoc, "pkg-1");
    expect(doc?.id).toBe(id);
    const heard = doc?.missed.map((e) => (e as CustomEvent<{ packet: { type: string; json?: string } }>).detail.packet) ?? [];
    expect(heard.map((p) => p.json ? (JSON.parse(p.json) as { type: string }).type : p.type)).toEqual(["ready", "cf:view:ready", "load"]);
    // Taken, it hears nothing more here: its tab does.
    say(id, { type: "message", json: JSON.stringify({ type: "cf:view:ready" }) });
    expect(doc?.missed).toHaveLength(3);
    expect(closes()).toEqual([]);
  });

  it("keeps its reads for its page's snapshot: once, for the last document taken, and not for long", () => {
    preloadFor("pr.get", '{"number":7}');
    const first = takePreloaded(srcDoc, "pkg-1")?.id ?? "";
    expect(takePrimes(first)).toEqual([{ command: "pr.get", argsJson: '{"number":7}' }]);
    expect(takePrimes(first)).toEqual([]);
    // A tab closed before its page had a snapshot: the next document's reads take their place.
    preloadFor("pr.get", '{"number":8}');
    const closed = takePreloaded(srcDoc, "pkg-1")?.id ?? "";
    preloadFor("pr.get", '{"number":9}');
    const next = takePreloaded(srcDoc, "pkg-1")?.id ?? "";
    expect([closed, next].every(Boolean) && closed !== next).toBe(true);
    expect(takePrimes(closed)).toEqual([]);
    vi.advanceTimersByTime(PRIMES_MS);
    expect(takePrimes(next)).toEqual([]);
  });

  it("is the diff view's for a comparison read ahead, with that read", () => {
    preloadFor("diff.get", '{"project":"p1","worktree":"/w"}');
    const id = takePreloaded(srcDoc, "pkg-1")?.id ?? "";
    expect(takePrimes(id)).toEqual([{ command: "diff.get", argsJson: '{"project":"p1","worktree":"/w"}' }]);
  });

  it("is one at most: the same press keeps it, a press on another package replaces it", () => {
    preloadFor("pr.get");
    preloadFor("pr.open");
    expect(mounts()).toHaveLength(1);
    const first = mounts()[0]?.id;
    ahead.prs = { srcDoc, session: "pkg-2", assets: {} };
    preloadFor("pr.get");
    expect(mounts()).toHaveLength(2);
    expect(closes()).toEqual([first]);
  });

  it("goes when the act is refused", () => {
    preloadFor("pr.open");
    preloadAnswered("pr.open", false);
    expect(closes()).toEqual([mounts()[0]?.id]);
    expect(takePreloaded(srcDoc, "pkg-1")).toBeUndefined();
  });

  it("goes when nothing takes it soon after the act answered: a tab that was open already", () => {
    preloadFor("pr.open");
    preloadAnswered("pr.open", true);
    vi.advanceTimersByTime(AFTER_REPLY_MS);
    expect(closes()).toEqual([mounts()[0]?.id]);
  });

  it("goes when the act asks and the answer is not there within its lifetime", () => {
    preloadFor("pr.open");
    vi.advanceTimersByTime(LIFETIME_MS);
    expect(closes()).toEqual([mounts()[0]?.id]);
    preloadAnswered("pr.open", true);
    expect(takePreloaded(srcDoc, "pkg-1")).toBeUndefined();
  });

  it("goes when the tab's page has another document or package session; another session makes the window ask again", () => {
    staleAhead.mockClear();
    preloadFor("pr.get");
    expect(takePreloaded(srcDoc, "pkg-2")).toBeUndefined();
    expect(closes()).toEqual([mounts()[0]?.id]);
    expect(staleAhead.mock.calls).toEqual([["pkg-1"]]);
    preloadFor("pr.get");
    expect(takePreloaded(documentSource("<p>other</p>", { entry: "ui/index.html" }), "pkg-1")).toBeUndefined();
    expect(closes()).toHaveLength(2);
    expect(staleAhead).toHaveBeenCalledOnce();
  });

  it("goes when its view fails to load", () => {
    preloadFor("pr.get");
    const id = mounts()[0]?.id as string;
    say(id, { type: "failed" });
    expect(closes()).toEqual([id]);
  });
});

describe("the tab that takes it", () => {
  function tab(session: string, onMessage: (m: unknown) => void, attach: (h: PageHandle | null) => void = () => {}) {
    return <NativePage srcDoc={srcDoc} assets={{}} packageSession={session} attach={attach} scheme="dark" background="#000" name="Review" testId="pr"
      blocked={false} onEnter={() => {}} onMessage={onMessage} onLoad={() => {}} onFailed={() => {}} />;
  }

  it("mounts nothing: it hears the handshake of the loaded document, then the page as any tab does", async () => {
    preloadFor("pr.open");
    const id = mounts()[0]?.id as string;
    say(id, { type: "ready" });
    say(id, { type: "message", json: JSON.stringify({ type: "cf:view:invoke", id: 1, command: "pr.merge", args: {} }) });
    say(id, { type: "message", json: JSON.stringify({ type: "cf:view:ready" }) });
    const heard: unknown[] = [];
    let handle: PageHandle | null = null;
    render(tab("pkg-1", (m) => heard.push((m as { data: unknown }).data), (h) => { handle ??= h; }));
    await act(async () => { await Promise.resolve(); });
    expect(mounts()).toHaveLength(1);
    expect((handle as PageHandle | null)?.id).toBe(id);
    expect((handle as PageHandle | null)?.taken).toBe(false);
    // It was loaded with no name: the tab gives it its own, and its theme.
    expect(packets.filter((p) => p.id === id && (p.type === "label" || p.type === "theme"))).toEqual([
      { type: "theme", id, scheme: "dark", background: "#000" }, { type: "label", id, name: "Review" },
    ]);
    expect(heard).toEqual([{ type: "cf:view:ready" }]);
    act(() => { say(id, { type: "message", json: JSON.stringify({ type: "cf:view:read", id: 2, command: "pr.get", args: {} }) }); });
    expect(heard).toEqual([{ type: "cf:view:ready" }, { type: "cf:view:read", id: 2, command: "pr.get", args: {} }]);
  });

  it("of another package session mounts its own, and the loaded one goes", () => {
    preloadFor("pr.open");
    const id = mounts()[0]?.id as string;
    render(tab("pkg-2", () => {}));
    expect(mounts()).toHaveLength(2);
    expect(mounts()[1]?.id).not.toBe(id);
    expect(closes()).toContain(id);
  });
});
