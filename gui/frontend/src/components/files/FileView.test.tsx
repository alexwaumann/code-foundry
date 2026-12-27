import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Code, ConnectError } from "@connectrpc/connect";
import { FileNotShownSchema } from "@/gen/codefoundry/v1/plugin_pb";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lookAtPath } from "@/api/files";
import { notify } from "@/lib/notify";
import { pagePreferences, reportPageErrors, type PluginView, type SurfaceUpdateView } from "@/api/plugin";
import { DefaultView } from "@/components/plugin/DefaultView";
import { PanelKeyContext } from "@/shell/panelKeyContext";
import { ShellPaneContext } from "@/shell/paneContext";
import { fileEditKey, handOver, useFileEditStore, type FileEdit } from "@/stores/fileEdit";
import { useLayoutStore } from "@/stores/layout";
import { applyPluginEvent, usePluginsStore } from "@/stores/plugins";
import { useMenus } from "@/components/plugin/tabMenu";
import { useSettingsStore } from "@/stores/settings";
import { registerFileFindHost } from "@/stores/fileFind";
import { useUiStore } from "@/stores/ui";
import { fileTab, type FileTarget } from "@/surfaces/fileTarget";
import { fileLocation } from "@/surfaces/pageLocation";
import { push, resetSurfaces, surfaces } from "@/test/pluginSurfaceFakes";
import { FileView } from "./FileView";
import { findMissing } from "./findMissing";
import { pressPagePath, resetPressedPath } from "./pagePath";

vi.mock("@/api/plugin", async (orig) => ({ ...(await orig<typeof import("@/api/plugin")>()), ...(await import("@/test/pluginSurfaceFakes")).surfaceFakes, pagePreferences: vi.fn(), reportPageErrors: vi.fn() }));
vi.mock("@/api/files", async (orig) => ({ ...(await orig<typeof import("@/api/files")>()), lookAtPath: vi.fn() }));
vi.mock("./findMissing", () => ({ findMissing: vi.fn() }));
vi.mock("@/stores/fileEdit", async (orig) => ({ ...(await orig<typeof import("@/stores/fileEdit")>()), handOver: vi.fn() }));
vi.mock("@/lib/notify", async (orig) => ({ ...(await orig<typeof import("@/lib/notify")>()), notify: vi.fn() }));
const runCommandForResult = vi.hoisted(() => vi.fn());
vi.mock("@/stores/commands", async (orig) => ({ ...(await orig<typeof import("@/stores/commands")>()), runCommandForResult }));
const viewers = vi.hoisted(() => ({ mounted: 0, gone: 0 }));
vi.mock("./FileTab", () => ({
  FileTab: function FileTab({ target }: { target: FileTarget }) {
    useEffect(() => {
      viewers.mounted += 1;
      return () => { viewers.gone += 1; };
    }, []);
    return <div data-testid="viewer">{target.path}:{target.line}</div>;
  },
}));
vi.mock("./HtmlFile", () => ({
  HtmlFile: function HtmlFile({ target }: { target: FileTarget }) {
    return <div data-testid="html-file">{target.path}</div>;
  },
}));

/** Which body a File tab has, and what the plugin chosen for it is told (FileView). */

const KIND = "plugin.reader.file";
const reader = {
  name: "reader", displayName: "Reader", enabled: true, state: "running", needsConsent: false,
  surfaces: [{ id: "file", title: "File", kind: KIND, provides: "file", scope: "file", when: "", icon: "", showCommand: "" }],
} as unknown as PluginView;
const INSTANCE = "reader/file/file:1:/w/src/a.ts";
const file: FileTarget = { project: "p1", base: "/w", path: "src/a.ts" };

const messages: Record<string, unknown>[] = [];
const mounts = () => messages.filter((m) => m.type === "mount").map((m) => m.id as string);
const posts = () => messages.filter((m) => m.id === mounts().at(-1) && m.type === "post").map((m) => m.data as Record<string, unknown>);
const snapshots = () => posts().filter((m) => m.type === "cf:view:snapshot");

function receive(data: object) {
  act(() => {
    window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id: mounts().at(-1), packet: { type: "message", origin: "null", json: JSON.stringify(data) }, present: true } }));
  });
}
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const send = async (...updates: SurfaceUpdateView[]) => {
  act(() => { push(updates); });
  await tick();
};
const state = (phase: "live" | "failed"): SurfaceUpdateView => ({ kind: "state", instance: INSTANCE, phase, message: "", pluginState: "running" });
const page: SurfaceUpdateView = {
  kind: "view", instance: INSTANCE, version: 1,
  page: { details: { labels: {} }, key: "ui/index.html", title: "File", html: "<p>file</p>", preferencesId: "binding", model: { path: "/w/src/a.ts" }, bundle: { entry: "ui/index.html", packageSession: "s", assets: {}, reads: [], commands: [] } },
};

function plugins(...list: PluginView[]) {
  act(() => { usePluginsStore.setState(applyPluginEvent({ byName: {}, order: [], loaded: false, epoch: 0, dirs: null }, { kind: "snapshot", plugins: list })); });
}
function choose(kind: string | null) {
  act(() => { useSettingsStore.setState({ snapshot: kind === null ? null : { values: { "plugins.file_view": kind }, path: "", revision: 1, loadError: "", issues: [], restartPending: [] } }); });
}
/** The tab the layout's pane "p" shows. */
function inFront(tabId: string) {
  act(() => { useLayoutStore.setState({ panes: { p: { id: "p", spaceId: "s", tabIds: ["t-1", "t-2"], active: tabId } } }); });
}
const view = (target: FileTarget, opts: { panelKey?: string; background?: boolean; focused?: boolean } = {}) => (
  <PanelKeyContext value={opts.panelKey ?? "thread:s-1"}>
    <ShellPaneContext value={{ paneId: "p", tabId: "t-1", focused: opts.focused ?? true, ...(opts.background && { background: true }) }}>
      <FileView tabId="files?path=x" target={target} />
    </ShellPaneContext>
  </PanelKeyContext>
);

beforeEach(() => {
  resetSurfaces();
  messages.length = 0;
  viewers.mounted = viewers.gone = 0;
  vi.stubGlobal("webkit", { messageHandlers: { pageViews: { postMessage: (m: Record<string, unknown>) => messages.push(m) } } });
  vi.mocked(pagePreferences).mockReset().mockResolvedValue({ state: "", shared: "" });
  vi.mocked(lookAtPath).mockReset().mockImplementation((base, path) => Promise.resolve({ path: path.startsWith("/") ? path : `${base}/${path}`, isDir: false, notFound: false }));
  vi.mocked(findMissing).mockReset();
  resetPressedPath();
  useFileEditStore.setState({ sessions: {} });
  vi.mocked(handOver).mockReset().mockResolvedValue(null);
  vi.mocked(notify).mockReset();
  inFront("t-1");
  plugins(reader);
  choose(KIND);
});
afterEach(() => {
  cleanup();
  // No document waits for the next test.
  window.dispatchEvent(new Event("pagehide"));
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("without a plugin chosen", () => {
  it("starts neither until the plugins are known, then the viewer where the view has no built-in, and asks nothing", async () => {
    choose(null);
    act(() => { usePluginsStore.setState({ byName: {}, order: [], loaded: false }); });
    render(view(file));
    expect(screen.getByTestId("plugin-opening")).toBeTruthy();
    expect(viewers.mounted).toBe(0);
    plugins(reader);
    choose("");
    await tick();
    expect(screen.getByTestId("viewer").textContent).toBe("src/a.ts:");
    expect(viewers.mounted).toBe(1);
    expect(lookAtPath).not.toHaveBeenCalled();
    expect(surfaces.streams).toHaveLength(0);
  });

  it("keeps the viewer of an edit while the plugins load", () => {
    act(() => { usePluginsStore.setState({ byName: {}, order: [], loaded: false }); });
    act(() => { useFileEditStore.setState({ sessions: { [fileEditKey("thread:s-1", fileTab(file).id)]: { view: null } as FileEdit } }); });
    render(view(file));
    expect(screen.getByTestId("viewer")).toBeTruthy();
  });

  it("draws it for a chosen plugin that is off, missing or asks for consent", () => {
    for (const list of [[], [{ ...reader, enabled: false }], [{ ...reader, needsConsent: true }], [{ ...reader, state: "failed" as const }]]) {
      plugins(...list);
      render(view(file));
      expect(screen.getByTestId("viewer")).toBeTruthy();
      cleanup();
    }
    expect(lookAtPath).not.toHaveBeenCalled();
  });
});

describe("the view's built-in", () => {
  // The daemon's map of built-ins: the bundled File Viewer draws the view when nothing is chosen.
  const builtIn = {
    name: "file-viewer", displayName: "File Viewer", enabled: true, state: "running", needsConsent: false, builtIn: true,
    surfaces: [{ id: "file", title: "File", kind: "plugin.file-viewer.file", provides: "file", builtInFor: "file", scope: "file", when: "", icon: "", showCommand: "", gallery: true }],
  } as unknown as PluginView;
  const instance = "file-viewer/file/file:1:/w/src/a.ts";
  const menu = () => useMenus.getState().get("t-1")?.fallback;

  it("draws a file when nothing is chosen, with the viewer one switch away in the tab menu while the app has it", async () => {
    plugins(reader, builtIn);
    choose("");
    render(view(file));
    await tick();
    expect(surfaces.streams.map((s) => s.ref)).toEqual([expect.objectContaining({ plugin: "file-viewer", surface: "file", target: "file:/w/src/a.ts" })]);
    await send({ ...state("live"), instance }, { ...page, instance });
    receive({ type: "cf:view:ready" });
    await tick();
    expect(screen.queryByTestId("viewer")).toBeNull();
    expect(mounts()).toHaveLength(1);
    expect(menu()?.title).toBe("Switch to Original");
    act(() => { menu()?.run(); });
    expect(screen.getByTestId("viewer")).toBeTruthy();
    expect(menu()?.title).toBe("Switch to Built-in");
    act(() => { menu()?.run(); });
    expect(screen.queryByTestId("viewer")).toBeNull();
    expect(viewers).toEqual({ mounted: 1, gone: 1 });
  });

  it("hands what the viewer edits over to the page as the user switches back, not as the tab goes behind another", async () => {
    plugins(reader, builtIn);
    choose("");
    const { rerender } = render(view(file));
    await tick();
    await send({ ...state("live"), instance }, { ...page, instance });
    receive({ type: "cf:view:ready" });
    await tick();
    act(() => { menu()?.run(); });
    const key = fileEditKey("thread:s-1", fileTab(file).id);
    act(() => { useFileEditStore.setState({ sessions: { [key]: { view: null } as FileEdit } }); });
    expect(screen.getByTestId("viewer")).toBeTruthy();

    inFront("t-2");
    rerender(view(file, { background: true }));
    await tick();
    inFront("t-1");
    rerender(view(file));
    await tick();
    expect(handOver).not.toHaveBeenCalled();
    expect(screen.getByTestId("viewer")).toBeTruthy();
    expect(menu()?.title).toBe("Switch to Built-in");

    act(() => { menu()?.run(); });
    expect(handOver).toHaveBeenCalledWith(key);
    // The viewer keeps it until the daemon holds it all and the session ends.
    expect(screen.getByTestId("viewer")).toBeTruthy();
    act(() => { useFileEditStore.setState({ sessions: {} }); });
    await tick();
    expect(screen.queryByTestId("viewer")).toBeNull();
    expect(surfaces.streams.map((s) => s.ref.plugin)).toContain("file-viewer");
    expect(notify).not.toHaveBeenCalled();
  });

  it("keeps an edit it cannot hand over in the viewer, says why, and offers the switch again", async () => {
    plugins(reader, builtIn);
    choose("");
    render(view(file));
    await tick();
    await send({ ...state("live"), instance }, { ...page, instance });
    receive({ type: "cf:view:ready" });
    await tick();
    act(() => { menu()?.run(); });
    const key = fileEditKey("thread:s-1", fileTab(file).id);
    act(() => { useFileEditStore.setState({ sessions: { [key]: { view: null } as FileEdit } }); });
    vi.mocked(handOver).mockResolvedValue("Another tab has newer unsaved edits of this file: keep yours or take theirs, then switch.");
    act(() => { menu()?.run(); });
    await tick();
    expect(vi.mocked(notify).mock.calls).toHaveLength(1);
    const told = vi.mocked(notify).mock.calls[0]?.[0];
    expect(told).toMatchObject({ level: "info", title: "The edits stay in the original" });
    expect(told?.description).toMatch(/^Another tab/);
    expect(screen.getByTestId("viewer")).toBeTruthy();
    expect(menu()?.title).toBe("Switch to Built-in");

    vi.mocked(handOver).mockResolvedValue(null);
    act(() => { menu()?.run(); });
    expect(handOver).toHaveBeenCalledTimes(2);
    act(() => { useFileEditStore.setState({ sessions: {} }); });
    await tick();
    expect(screen.queryByTestId("viewer")).toBeNull();
    // The page is opened anew, and offers the original again once it is there.
    await send({ ...state("live"), instance }, { ...page, instance });
    expect(menu()?.title).toBe("Switch to Original");
  });

  it("offers the way back to a tab that comes back on the viewer with an edit, as after a move", async () => {
    plugins(reader, builtIn);
    choose("");
    const key = fileEditKey("thread:s-1", fileTab(file).id);
    act(() => { useFileEditStore.setState({ sessions: { [key]: { view: null } as FileEdit } }); });
    render(view(file));
    await tick();
    expect(screen.getByTestId("viewer")).toBeTruthy();
    expect(surfaces.streams).toHaveLength(0);
    expect(menu()?.title).toBe("Switch to Built-in");
    act(() => { menu()?.run(); });
    expect(handOver).toHaveBeenCalledWith(key);
  });

  it("stands in for a chosen plugin that cannot draw", async () => {
    plugins({ ...reader, enabled: false }, builtIn);
    render(view(file));
    await tick();
    expect(surfaces.streams.map((s) => s.ref.plugin)).toEqual(["file-viewer"]);
    expect(screen.queryByTestId("viewer")).toBeNull();
  });

  it("leaves a folder to the viewer", async () => {
    plugins(builtIn);
    choose("");
    vi.mocked(lookAtPath).mockResolvedValueOnce({ path: "/w/src", isDir: true, notFound: false });
    render(view({ ...file, path: "src" }));
    await tick();
    expect(screen.getByTestId("viewer")).toBeTruthy();
  });
});

describe("a thread's page and an HTML file shown Rendered", () => {
  afterEach(() => {
    useFileEditStore.setState({ held: {} });
  });
  const html = { ...file, path: "out/report.html" };
  const ASK = { id: "a1", thread: "s-2", note: "" };
  const held = () => { useFileEditStore.setState({ held: { "/w/out/report.html": "/w/out/report.html" } }); };

  it.each<[string, Partial<FileTarget>, string | null]>([
    ["a thread's page", { path: "out/report.html", page: { title: "Report" } }, KIND],
    ["an HTML file", { path: "out/report.html" }, KIND],
    ["an HTML file, no plugin chosen", { path: "out/report.html" }, null],
  ])("%s: the app's own body, whatever is chosen", async (_name, more, kind) => {
    choose(kind);
    render(view({ ...file, ...more }));
    await tick();
    expect(screen.getByTestId("html-file")).toBeTruthy();
    expect(screen.queryByTestId("viewer")).toBeNull();
    expect(surfaces.streams).toHaveLength(0);
  });

  it.each<[string, () => void, Partial<FileTarget>]>([
    ["Source picked in the tab", () => {}, { look: "source" }],
    ["Source picked in a thread's page", () => {}, { page: { title: "Report" }, look: "source" }],
    ["opened at a line", () => {}, { line: 12, seq: 1 }],
    ["opened to edit", () => {}, { edit: true }],
    ["a thread's page opened to edit", () => {}, { page: { title: "Report" }, edit: true }],
    ["a thread's request to edit it", () => {}, { edit: true, ask: ASK }],
    ["text Code Foundry holds", held, {}],
  ])("%s: its Source, the chosen view's", async (_name, given, more) => {
    given();
    render(view({ ...html, ...more }));
    await tick();
    expect(screen.queryByTestId("html-file")).toBeNull();
    expect(surfaces.streams).toHaveLength(1);
  });

  it.each<[string, () => void, Partial<FileTarget>]>([
    ["text Code Foundry holds", held, {}],
    ["a thread's request to edit it", () => {}, { edit: true, ask: ASK }],
    ["a line", () => {}, { line: 12, seq: 1 }],
  ])("Rendered picked in the tab shows Rendered over %s", async (_name, given, more) => {
    given();
    render(view({ ...html, ...more, look: "rendered" }));
    await tick();
    expect(screen.getByTestId("html-file")).toBeTruthy();
    expect(surfaces.streams).toHaveLength(0);
  });

  it("Source with no plugin chosen is the viewer's, and Rendered picked again takes the tab back", () => {
    choose(null);
    const tab = render(view({ ...html, look: "source" }));
    expect(screen.getByTestId("viewer")).toBeTruthy();
    tab.rerender(view({ ...html, look: "rendered" }));
    expect(screen.getByTestId("html-file")).toBeTruthy();
    expect(screen.queryByTestId("viewer")).toBeNull();
  });

  it("a session of the viewer's keeps the tab, Rendered picked or not", async () => {
    useFileEditStore.setState({ sessions: { [fileEditKey("thread:s-1", fileTab(html).id)]: { view: null } as FileEdit } });
    render(view({ ...html, look: "rendered" }));
    await tick();
    expect(screen.getByTestId("viewer")).toBeTruthy();
    useFileEditStore.setState({ sessions: {} });
  });

  it("is kept behind another tab, where its page runs", async () => {
    render(view(html, { background: true }));
    await tick();
    expect(screen.getByTestId("html-file")).toBeTruthy();
  });
});

describe("what stays with the viewer", () => {
  it("a file being edited, until the edit ends", async () => {
    const key = fileEditKey("thread:s-1", fileTab(file).id);
    useFileEditStore.setState({ sessions: { [key]: { view: null } as FileEdit } });
    render(view(file));
    await tick();
    expect(screen.getByTestId("viewer")).toBeTruthy();
    expect(surfaces.streams).toHaveLength(0);
    act(() => { useFileEditStore.setState({ sessions: {} }); });
    await tick();
    expect(surfaces.streams).toHaveLength(1);
  });

  it("a folder, and a file that cannot be read", async () => {
    vi.mocked(lookAtPath).mockResolvedValueOnce({ path: "/w/src", isDir: true, notFound: false });
    render(view({ ...file, path: "src" }));
    await tick();
    expect(screen.getByTestId("viewer").textContent).toBe("src:");
    vi.mocked(lookAtPath).mockRejectedValueOnce(new ConnectError("outside the home directory", Code.InvalidArgument));
    render(view({ ...file, path: "/etc/hosts" }));
    await tick();
    expect(screen.getByText("/etc/hosts:")).toBeTruthy();
    expect(surfaces.streams).toHaveLength(0);
  });
});

describe("the viewer in the page's place", () => {
  const menu = () => useMenus.getState().get("t-1")?.fallback;
  function editing(on: boolean) {
    act(() => { useFileEditStore.setState({ sessions: on ? { [fileEditKey("thread:s-1", fileTab(file).id)]: { view: null } as FileEdit } : {} }); });
  }

  async function opened(from: FileTarget = file) {
    const tab = render(view(from));
    await tick();
    await send(state("live"), page);
    receive({ type: "cf:view:ready" });
    await tick();
    expect(screen.queryByTestId("viewer")).toBeNull();
    return tab;
  }

  it("stays the same one while an edit starts and ends, after a switch to the original", async () => {
    await opened();
    act(() => { menu()?.run(); });
    expect(screen.getByTestId("viewer")).toBeTruthy();
    for (const on of [true, false]) {
      editing(on);
      await tick();
      expect(viewers).toEqual({ mounted: 1, gone: 0 });
    }
    expect(mounts()).toHaveLength(1);
    // Back to the page from there.
    expect(menu()?.title).toBe("Show Reader");
    act(() => { menu()?.run(); });
    expect(viewers).toEqual({ mounted: 1, gone: 1 });
    expect(mounts()).toHaveLength(2);
  });

  it("stays the same one after the page failed, without the plugin's strip above an edit", async () => {
    await opened();
    receive({ type: "cf:view:failed" });
    const retry = screen.getByRole("button", { name: "Retry Reader" });
    expect(retry.closest(".hidden")).toBeNull();
    editing(true);
    await tick();
    expect(retry.closest(".hidden")).toBeTruthy();
    editing(false);
    await tick();
    expect(screen.getByRole("button", { name: "Retry Reader" })).toBe(retry);
    expect(retry.closest(".hidden")).toBeNull();
    expect(viewers).toEqual({ mounted: 1, gone: 0 });
    fireEvent.click(retry);
    expect(viewers.gone).toBe(1);
  });

  it("gives the page the line that the editor was at, and no line to follow again", async () => {
    await opened({ ...file, line: 12, seq: 7 });
    expect(snapshots().at(-1)).toMatchObject({ draft: null, location: { line: 12, seq: 7 } });
    const key = fileEditKey("thread:s-1", fileTab(file).id);
    for (const [line, documents] of [[1140, 2], [3, 3]] as const) {
      act(() => { useFileEditStore.setState({ sessions: { [key]: { view: {}, path: "/w/src/a.ts" } as FileEdit } }); });
      await tick();
      const gone = registerFileFindHost(key, { root: document.body, step: vi.fn(), opened: vi.fn(), finish: vi.fn(), handOff: vi.fn(), place: () => ({ line: line - 1, character: 0 }) });
      act(() => { useFileEditStore.setState({ sessions: {} }); });
      gone();
      await tick();
      await send(state("live"), page);
      await tick();
      // Not the document that has this file at its old place, which is still there for a moment.
      expect(mounts()).toHaveLength(documents);
      receive({ type: "cf:view:ready" });
      await tick();
      expect(snapshots().at(-1)?.draft).toEqual({ "cf.code": { "/w/src/a.ts": { line, offset: 0, left: 0, reveal: 7 } } });
    }
  });

  it("goes when the plugin is back during an edit only once that ends", async () => {
    await opened();
    await send(state("failed"));
    editing(true);
    await send(state("live"), page);
    expect(viewers).toEqual({ mounted: 1, gone: 0 });
    expect(surfaces.streams).toHaveLength(0);
    editing(false);
    await tick();
    expect(viewers.gone).toBe(1);
    await send(state("live"), page);
    expect(screen.getByTestId("plugin-document")).toBeTruthy();
  });

  it("keeps the one that is up when the plugin goes off", async () => {
    await opened();
    await send(state("failed"));
    plugins({ ...reader, enabled: false });
    await tick();
    expect(viewers).toEqual({ mounted: 1, gone: 0 });
  });
});

describe("the plugin's page", () => {
  it("gets the absolute path and the tab's thread, and no other context", async () => {
    render(view(file));
    expect(screen.queryByTestId("viewer")).toBeNull();
    await tick();
    expect(surfaces.streams.map((s) => s.ref)).toEqual([expect.objectContaining({ plugin: "reader", surface: "file", target: "file:/w/src/a.ts", context: expect.objectContaining({ activeThreadId: "s-1", activeProjectId: "", activeWorktreePath: "" }) as object })]);
    cleanup();
    render(view(file, { panelKey: "" }));
    await tick();
    expect(surfaces.streams[0]?.ref.context.activeThreadId).toBe("");
  });

  it("gets the file that a wrong path meant, and a missing one as it was named", async () => {
    vi.mocked(lookAtPath).mockResolvedValue({ path: "/w/a.ts", isDir: false, notFound: true });
    vi.mocked(findMissing).mockResolvedValueOnce("/w/src/a.ts").mockResolvedValueOnce(null);
    render(view({ ...file, path: "a.ts" }));
    await tick();
    expect(findMissing).toHaveBeenCalledWith("p1", "/w", "/w/a.ts", expect.any(AbortSignal));
    expect(surfaces.streams[0]?.ref.target).toBe("file:/w/src/a.ts");
    cleanup();
    render(view({ ...file, path: "a.ts" }));
    await tick();
    expect(surfaces.streams[0]?.ref.target).toBe("file:/w/a.ts");
  });

  it("takes the file that the press began to look for, once", async () => {
    pressPagePath({ project: "p1", base: "/w", path: "src/a.ts", named: false });
    render(view(file));
    await tick();
    expect(lookAtPath).toHaveBeenCalledTimes(1);
    expect(surfaces.streams[0]?.ref.target).toBe("file:/w/src/a.ts");
    cleanup();
    render(view(file));
    await tick();
    expect(lookAtPath).toHaveBeenCalledTimes(2);
  });

  it("opens at once on a return, with the path found last, and goes on if it is another now", async () => {
    vi.mocked(lookAtPath).mockResolvedValue({ path: "/w/back.ts", isDir: false, notFound: true });
    vi.mocked(findMissing).mockResolvedValueOnce("/w/old/back.ts");
    const back = { ...file, path: "back.ts" };
    render(view(back));
    expect(surfaces.streams).toHaveLength(0);
    await tick();
    cleanup();
    await tick();
    let answer!: (path: string) => void;
    vi.mocked(findMissing).mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    render(view(back));
    expect(surfaces.streams.map((s) => s.ref.target)).toEqual(["file:/w/old/back.ts"]);
    await tick();
    answer("/w/new/back.ts");
    await tick();
    expect(surfaces.streams.map((s) => s.ref.target)).toEqual(["file:/w/new/back.ts"]);
  });

  it("moves to a line, and to the same line again, in the document that is up", async () => {
    const tab = render(view(file));
    await tick();
    await send(state("live"), page);
    receive({ type: "cf:view:ready" });
    await tick();
    expect(snapshots().at(-1)).toMatchObject({ model: { path: "/w/src/a.ts" }, location: null });
    tab.rerender(view({ ...file, line: 12, endLine: 30, seq: 100 }));
    expect(snapshots().at(-1)?.location).toEqual({ line: 12, endLine: 30, seq: 100 });
    tab.rerender(view({ ...file, line: 12, seq: 101 }));
    expect(snapshots().at(-1)?.location).toEqual({ line: 12, seq: 101 });
    const sent = posts().length;
    tab.rerender(view({ ...file, line: 12, seq: 101 }));
    expect(posts()).toHaveLength(sent);
    // A tab from before the openings were numbered.
    tab.rerender(view({ ...file, line: 3 }));
    expect(snapshots().at(-1)?.location).toEqual({ line: 3, seq: 0 });
    expect(mounts()).toHaveLength(1);
    expect(lookAtPath).toHaveBeenCalledTimes(1);
  });

  it("is given a thread's request and a file opened to edit, in its location", async () => {
    const asked: FileTarget = { ...file, edit: true, ask: { id: "r-1", thread: "s-1", note: "set the port" } };
    const tab = render(view(asked));
    expect(screen.queryByTestId("viewer")).toBeNull();
    await tick();
    await send(state("live"), page);
    receive({ type: "cf:view:ready" });
    await tick();
    expect(snapshots().at(-1)?.location).toEqual({ seq: 0, edit: true, create: true, ask: { id: "r-1", threadId: "s-1", threadName: "", note: "set the port" } });
    tab.rerender(view({ ...file, edit: true }));
    expect(snapshots().at(-1)?.location).toEqual({ seq: 0, edit: true });
    expect(mounts()).toHaveLength(1);
  });

  it("is given a tab that waits for its thread's checkout", async () => {
    render(view({ ...file, heldFor: "s-1" }));
    await tick();
    expect(screen.queryByTestId("viewer")).toBeNull();
    expect(surfaces.streams).toHaveLength(1);
  });

  it("gets a file that a request lets the user make as it was named, not one found elsewhere", async () => {
    vi.mocked(lookAtPath).mockResolvedValue({ path: "/w/a.ts", isDir: false, notFound: true });
    vi.mocked(findMissing).mockResolvedValue("/w/src/a.ts");
    render(view({ ...file, path: "a.ts", edit: true, ask: { id: "r-1", thread: "s-1", note: "" } }));
    await tick();
    expect(findMissing).not.toHaveBeenCalled();
    expect(surfaces.streams[0]?.ref.target).toBe("file:/w/a.ts");
  });

  it("is told why the tab goes nowhere when the page sets the location", async () => {
    render(view({ ...file, line: 12 }));
    await tick();
    await send(state("live"), page);
    receive({ type: "cf:view:ready" });
    receive({ type: "cf:view:location", instance: INSTANCE, change: { line: 3 } });
    await tick();
    expect(vi.mocked(reportPageErrors).mock.calls.at(-1)?.[1]).toMatchObject([{ message: "setLocation: line is not for the page to set" }]);
    // Dismiss with no request standing: taken, and nothing changes.
    const reports = vi.mocked(reportPageErrors).mock.calls.length;
    receive({ type: "cf:view:location", instance: INSTANCE, change: { ask: null } });
    await tick();
    expect(vi.mocked(reportPageErrors).mock.calls).toHaveLength(reports);
  });

  it.each(["thread:s-1", ""])("keeps its watch and its document whatever else is selected (tab of %j)", async (panelKey) => {
    act(() => { useUiStore.getState().select({ kind: "thread", id: "s-1" }); });
    const tab = render(view(file, { panelKey }));
    await tick();
    await send(state("live"), page);
    receive({ type: "cf:view:ready" });
    await tick();
    const [stream] = surfaces.streams;
    expect(mounts()).toHaveLength(1);
    const sent = posts().length;
    for (const selection of [{ kind: "thread", id: "s-4" }, { kind: "none" }, { kind: "thread", id: "s-1" }] as const) {
      act(() => { useUiStore.getState().select(selection); });
      tab.rerender(view(file, { panelKey, focused: selection.kind === "none" }));
      await tick();
    }
    expect(surfaces.streams).toEqual([stream]);
    expect(surfaces.streams[0]).toBe(stream);
    expect(mounts()).toHaveLength(1);
    expect(posts()).toHaveLength(sent);
  });

  it("leaves the viewer to a file that pages may not read", async () => {
    surfaces.refusal = new ConnectError("pages may not read this file", Code.FailedPrecondition);
    render(view({ ...file, path: ".env" }));
    await tick();
    expect(screen.getByTestId("viewer").textContent).toBe(".env:");
    expect(screen.queryByText(/may not read/)).toBeNull();
    expect(mounts()).toHaveLength(0);
  });

  it("offers Show for a file that the user may show it, and opens the page in this tab once shown", async () => {
    surfaces.refusal = new ConnectError("this file is shown to a plugin's view only when the user asks for it in its tab", Code.FailedPrecondition, undefined, [{ desc: FileNotShownSchema, value: {} }]);
    runCommandForResult.mockReset().mockResolvedValue({ message: "shown" });
    render(view({ project: "", base: "/h", path: ".npmrc" }));
    await tick();
    expect(screen.getByTestId("file-not-shown").textContent).toContain(".npmrc");
    expect(screen.queryByTestId("viewer")).toBeNull();
    surfaces.refusal = null;
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    await tick();
    // For the layout's tab, which the page's calls name too.
    expect(runCommandForResult).toHaveBeenCalledWith("file.show", { tab: "t-1", path: "/h/.npmrc" }, expect.anything());
    expect(screen.queryByTestId("file-not-shown")).toBeNull();
    expect(surfaces.streams.map((s) => [s.ref.target, s.ref.tabId])).toEqual([["file:/h/.npmrc", "t-1"]]);
  });

  it("keeps the card when Show is refused", async () => {
    surfaces.refusal = new ConnectError("not shown", Code.FailedPrecondition, undefined, [{ desc: FileNotShownSchema, value: {} }]);
    runCommandForResult.mockReset().mockResolvedValue(null);
    render(view({ project: "", base: "/h", path: ".npmrc" }));
    await tick();
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    await tick();
    expect(screen.getByTestId("file-not-shown")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show" })).toHaveProperty("disabled", false);
  });

  it("tells a page of a thread's request only once the user showed it the file in its tab", async () => {
    surfaces.refusal = new ConnectError("not shown", Code.FailedPrecondition, undefined, [{ desc: FileNotShownSchema, value: {} }]);
    const asked: FileTarget = { project: "", base: "/h", path: ".npmrc", edit: true, ask: { id: "r-1", thread: "s-1", note: "rotate the token" } };
    const location = fileLocation(asked, "Fix login", null);
    const body = (shows: number) => (
      <PanelKeyContext value="thread:s-1">
        <ShellPaneContext value={{ paneId: "p", tabId: "t-1", focused: true }}>
          <DefaultView key={shows} view="file" tabId="t-1" target="file:/h/.npmrc" location={location} notShownView={<p data-testid="file-not-shown" />}>
            <p data-testid="viewer" />
          </DefaultView>
        </ShellPaneContext>
      </PanelKeyContext>
    );
    const tab = render(body(0));
    await tick();
    expect(screen.getByTestId("file-not-shown")).toBeTruthy();
    expect(mounts()).toHaveLength(0);
    expect(messages.some((m) => JSON.stringify(m).includes("rotate the token"))).toBe(false);
    // Shown in this tab: the view opens anew (FileView's key), and its page hears of the request.
    surfaces.refusal = null;
    tab.rerender(body(1));
    await tick();
    await send(state("live"), page);
    receive({ type: "cf:view:ready" });
    await tick();
    expect(surfaces.streams.map((s) => s.ref.tabId)).toEqual(["t-1"]);
    expect(snapshots().at(-1)?.location).toEqual({ seq: 0, edit: true, create: true, ask: { id: "r-1", threadId: "s-1", threadName: "Fix login", note: "rotate the token" } });
  });

  it("is another target when the file is in another checkout now", async () => {
    const tab = render(view(file));
    await tick();
    await send(state("live"), page);
    receive({ type: "cf:view:ready" });
    await tick();
    const [stream] = surfaces.streams;
    const moved = "reader/file/file:2:/w/src/a.ts";
    await send({ ...state("live"), instance: moved });
    // Nothing of the old view stands in for the new one.
    expect(screen.queryByTestId("plugin-document")).toBeNull();
    expect(screen.queryByTestId("viewer")).toBeNull();
    await send({ ...page, instance: moved });
    expect(screen.getByRole("status", { name: "Loading view" })).toBeTruthy();
    expect(snapshots().map((m) => m.instance)).toEqual([INSTANCE, moved]);
    expect(mounts()).toHaveLength(1);
    tab.rerender(view(file));
    expect(surfaces.streams).toEqual([stream]);
  });

  it("gives way to the viewer when it fails, and comes back", async () => {
    render(view({ ...file, line: 7, seq: 1 }));
    await tick();
    await send(state("live"), page);
    expect(screen.queryByTestId("viewer")).toBeNull();
    await send(state("failed"));
    expect(screen.getByTestId("viewer").textContent).toBe("src/a.ts:7");
    await send(state("live"), page);
    expect(screen.queryByTestId("viewer")).toBeNull();
  });

  it("asks again when the daemon did not answer, with the viewer meanwhile", async () => {
    vi.useFakeTimers();
    vi.mocked(lookAtPath).mockRejectedValueOnce(new ConnectError("gone", Code.Unavailable));
    render(view(file));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByTestId("viewer")).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(surfaces.streams).toHaveLength(1);
  });

  it("starts no viewer behind another tab", () => {
    plugins();
    render(view(file, { background: true }));
    expect(screen.queryByTestId("viewer")).toBeNull();
  });
});
