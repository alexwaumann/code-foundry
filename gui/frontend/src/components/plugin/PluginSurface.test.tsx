import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { PluginTabItems } from "./PluginTabItems";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Code, ConnectError } from "@connectrpc/connect";
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { FileNotShownSchema, PageCallFailureSchema } from "@/gen/codefoundry/v1/plugin_pb";
import type { CommandView } from "@/api/command";
import { documentFetch } from "@/api/documentFetch";
import { credentialFetch, pageCredential } from "@/api/pageCredential";
import { wakeAllStreams } from "@/api/stream";
import { readPluginPage, pagePreferences, reportPageErrors, requestPageBackend, type PluginPage, type PluginStateView, type PluginView, type SurfacePhaseView, type SurfaceUpdateView } from "@/api/plugin";
import { ConfirmDialog } from "@/components/confirm/ConfirmDialog";
import { pageCall } from "@/test/pageActFake";
import * as notices from "@/lib/notify";
import { useCommandsStore } from "@/stores/commands";
import { answerConfirm, useConfirmStore } from "@/stores/confirm";
import { contextKey, getUiContext } from "@/stores/context";
import { applyIntent } from "@/stores/intents";
import { findTab, makeTab, openTab, shownTab, tabPlace, type Tab } from "@/shell/host";
import { applyPluginEvent, usePluginsStore } from "@/stores/plugins";
import { runPageAction, startSurfaceWatch, usePluginSurfacesStore } from "@/stores/pluginSurfaces";
import { useUiStore } from "@/stores/ui";
import { pageSaveOf } from "@/stores/pageOnSave";
import { handInFirst, isUnheld } from "@/stores/pageUnheld";
import { layoutSettled, resetFakeLayout, threadSeed } from "@/test/fakeLayout";
import { confirmFirst, daemon, invocationsOf, resetDaemon } from "@/test/daemonFakes";
import { watchDaemon } from "@/test/pageWatchFakes";
import { drop, push, resetSurfaces, surfaces } from "@/test/pluginSurfaceFakes";
import { seedWorld } from "@/test/projectsWorld";
import { PageCaptureContext, type PageCapture } from "./pageCapture";
import { PanelKeyContext } from "@/shell/panelKeyContext";
import { ShellPaneContext } from "@/shell/paneContext";
import { pageCachePolicy, useBackgroundPanes } from "@/shell/pageCache";
import { PluginSurface } from "./PluginSurface";
import { changeShared } from "./sharedPreferences";
import { DefaultView } from "./DefaultView";
import { GalleryView } from "@/components/gallery/GalleryView";
import { useSettingsStore } from "@/stores/settings";
import { listSetting } from "@/lib/settingList";

vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
vi.mock("@/api/documentFetch", () => ({ documentFetch: vi.fn() }));
vi.mock("@/api/pageCredential", () => ({ pageCredential: vi.fn(), credentialFetch: vi.fn() }));
vi.mock("@/api/pageWatches", async () => (await import("@/test/pageWatchFakes")).watchFakes);
vi.mock("@/api/plugin", async (orig) => ({ ...(await orig<typeof import("@/api/plugin")>()), ...(await import("@/test/pluginSurfaceFakes")).surfaceFakes, requestPageBackend: vi.fn(), pagePreferences: vi.fn(), reportPageErrors: vi.fn(() => Promise.resolve()), readPluginPage: (await import("@/test/pageActFake")).pageCall }));
vi.mock("@/api/pageAct", async orig => ({ ...(await orig<typeof import("@/api/pageAct")>()), ...(await import("@/test/pageActFake")).pageActFakes }));
vi.mock("@/api/layout", async (orig) => (await import("@/test/fakeLayout")).fakeLayoutApi(await orig()));

/**
 * One plugin surface tab, its view's stream faked (src/test/pluginSurfaceFakes.ts): the page
 * and what it can ask for, its actions, the plugin going down, and the intents a plugin sends
 * (InvokeCommand, ShowView).
 */

const hello = {
  name: "hello",
  displayName: "Hello",
  surfaces: [
    { id: "demo", title: "Hello Demo", icon: "sparkles", scope: "thread", when: "", showCommand: "plugin.hello.show.demo", kind: "plugin.hello.demo" },
    { id: "pinned", title: "Hello Pinned", icon: "pin", scope: "thread", when: "", showCommand: "plugin.hello.show.pinned", kind: "plugin.hello.pinned" },
  ],
} as unknown as PluginView;

const command = (name: string, title: string): CommandView => ({ name, title, description: "", category: "Hello", args: [], keybindings: [], available: true });
const INSTANCE = "hello/demo/thread:s-3";
/** The surface's page at a version. */
const pageAt = (version: number, page: Partial<PluginPage> = {}): SurfaceUpdateView => ({
  kind: "view", instance: INSTANCE, version, page: { key: "demo", title: "Compare", html: "<p>demo</p>", actions: ["click"], details: { labels: { click: "Click me" } }, ...page },
});

async function tick(): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

/** Thread s-3 selected, a tab linked to it showing the hello demo (the layout's tab), live, without a page yet. */
async function openDemo(capture: PageCapture | null = null): Promise<Tab> {
  const made = makeTab("plugin.hello.demo", "Hello Demo");
  await act(async () => {
    openTab("current", made);
    await layoutSettled();
  });
  const tab = findTab("current", made.id) as Tab;
  render(
    <PageCaptureContext.Provider value={capture}>
      <PluginSurface tab={tab} />
      <ConfirmDialog />
    </PageCaptureContext.Provider>,
  );
  await tick();
  await send({ kind: "state", instance: INSTANCE, phase: "live", message: "", pluginState: "running" });
  await waitFor(() => {
    expect(screen.getByTestId("plugin-surface").dataset.phase).toBe("live");
  });
  return tab;
}

/** Updates down the surface's stream, as the plugin host sends them. */
async function send(...updates: SurfaceUpdateView[]): Promise<void> {
  act(() => {
    push(updates);
  });
  await tick();
}

const surface = () => screen.getByTestId("plugin-surface");
/** A page sends the watches that one task began as one list. */
const asWatch = (entry: Record<string, unknown>) => ({ type: "cf:view:watchResources", watches: [entry] });

beforeEach(async () => {
  await resetFakeLayout(threadSeed("s-3"));
  resetDaemon();
  resetSurfaces();
  watchDaemon.reset();
  seedWorld();
  usePluginSurfacesStore.setState({ watches: {}, pending: {} });
  usePluginsStore.setState(applyPluginEvent({ byName: {}, order: [], loaded: false, epoch: 0, dirs: null }, { kind: "snapshot", plugins: [hello] }));
  act(() => {
    useUiStore.getState().select({ kind: "thread", id: "s-3" });
  });
  const sel = useUiStore.getState().selection;
  // The daemon's list for this context (a command run reads it again).
  daemon.commands = [command("plugin.hello.show.demo", "Show Hello Demo"), command("plugin.hello.greet", "Greet"), command("plugin.hello.forget", "Forget")];
  useCommandsStore.setState({ commands: daemon.commands, contextKey: contextKey(getUiContext(sel)) });
});

afterEach(cleanup);

describe("PluginSurface", () => {
  it("ignores delayed answers when a reopened watch has a new act on the same key", async () => {
    const ref = { plugin: "hello", surface: "demo", context: getUiContext() };
    const open = async () => {
      const close = startSurfaceWatch("tab", ref);
      await tick();
      await send(pageAt(1));
      return close;
    };
    const answers: ((version: number) => void)[] = [];
    surfaces.answer = () => new Promise((resolve) => { answers.push(resolve); });
    const close = await open();
    const first = runPageAction("tab", "save");
    close();
    const closeNext = await open();
    const second = runPageAction("tab", "save");
    answers[0]?.(1);
    expect(await first).toEqual({ ok: true, data: null });
    expect(usePluginSurfacesStore.getState().pending.tab?.save).toBeDefined();
    answers[1]?.(1);
    expect(await second).toEqual({ ok: true, data: null });
    expect(usePluginSurfacesStore.getState().pending.tab?.save).toBeUndefined();
    closeNext();
  });

  it("opens one watch with the panel's thread, the surface's title over the tab until its page comes", async () => {
    await openDemo();
    expect(surfaces.streams.map((s) => [s.ref.plugin, s.ref.surface, s.ref.context.activeThreadId])).toEqual([["hello", "demo", "s-3"]]);
    expect(within(surface()).getByTestId("plugin-title").textContent).toBe("Hello Demo");
    expect(within(surface()).getByTestId("plugin-opening")).toBeTruthy();
    await send(pageAt(1));
    expect(within(surface()).queryByTestId("plugin-opening")).toBeNull();
    expect(within(surface()).queryByTestId("plugin-title")).toBeNull();
  });

  it("a plugin that goes down says so in place of its page and offers a restart; back up, it is live", async () => {
    await openDemo();
    await send(pageAt(1), { kind: "state", instance: INSTANCE, phase: "plugin-down", message: "", pluginState: "crashed" });
    expect(within(surface()).getByTestId("plugin-down").textContent).toContain("Hello crashed");
    expect(screen.queryByText("Compare")).toBeNull();
    fireEvent.click(within(surface()).getByTestId("plugin-restart"));
    await tick();
    expect(invocationsOf("plugin.restart").map((i) => i.args)).toEqual([{ plugin: "hello" }]);
    await send({ kind: "state", instance: INSTANCE, phase: "live", message: "", pluginState: "running" });
    expect(within(surface()).queryByTestId("plugin-down")).toBeNull();
    expect(surface().dataset.phase).toBe("live");
    expect(screen.getByText("Compare")).toBeTruthy();
  });
});

// The tab is a thin caller of PluginSurfaceBody (the shot page's too): what it decides itself.
describe("PluginSurface's own states", () => {
  it.each([false, true])("keeps a global surface's watch when the selection changes, and acts with the new one (background tabs: %s)", async (backgroundTabs) => {
    const board = { ...hello, backgroundTabs, surfaces: hello.surfaces.map((s) => ({ ...s, scope: "global" })) } as PluginView;
    usePluginsStore.setState({ byName: { hello: board } });
    act(() => { useUiStore.getState().select({ kind: "none" }); });
    const tab = makeTab("plugin.hello.demo", "Board");
    const mounted = render(<PluginSurface tab={tab} />);
    await tick();
    const stream = surfaces.streams[0];
    expect(stream?.ref.context.activeThreadId).toBe("");
    await send({ kind: "state", instance: INSTANCE, phase: "live", message: "", pluginState: "running" }, pageAt(1));
    const body = screen.getByText("Compare");
    for (const selection of [{ kind: "thread", id: "s-4" }, { kind: "none" }, { kind: "thread", id: "s-3" }] as const) {
      await act(async () => {
        useUiStore.getState().select(selection);
        await layoutSettled();
      });
      expect(surfaces.streams).toEqual([stream]);
      expect(screen.getByText("Compare")).toBe(body);
    }
    const watchKey = Object.keys(usePluginSurfacesStore.getState().watches)[0] ?? "";
    await act(() => runPageAction(watchKey, "save"));
    expect(surfaces.acts.at(-1)?.context?.activeThreadId).toBe("s-3");
    mounted.unmount();
  });

  it("follows the selection with a global surface whose when clause reads it", async () => {
    const board = { ...hello, surfaces: hello.surfaces.map((s) => ({ ...s, scope: "global", when: "thread.running" })) };
    usePluginsStore.setState({ byName: { hello: board } });
    const mounted = render(<PluginSurface tab={makeTab("plugin.hello.demo", "Board")} />);
    await tick();
    expect(surfaces.streams[0]?.ref.context.activeThreadId).toBe("s-3");
    await act(async () => {
      useUiStore.getState().select({ kind: "thread", id: "s-4" });
      await layoutSettled();
    });
    expect(surfaces.streams.map((x) => x.ref.context.activeThreadId)).toEqual(["s-4"]);
    mounted.unmount();
  });

  it("restores the pinned scope when there is no shortcut and keeps its stream across selection changes", async () => {
    useCommandsStore.setState({ commands: daemon.commands.map((c) => ({ ...c, available: false })) });
    const tab = makeTab("plugin.hello.demo", "PR #42", { scope: "pr:owner/repo#42" });
    const mounted = render(<PluginSurface tab={tab} />);
    await tick();
    const stream = surfaces.streams[0];
    expect(stream?.ref).toMatchObject({ plugin: "hello", surface: "demo", target: tab.params.scope, context: { activeThreadId: "", activeProjectId: "" } });
    await act(async () => {
      useUiStore.getState().select({ kind: "thread", id: "s-4" });
      await layoutSettled();
    });
    expect(surfaces.streams).toHaveLength(1);
    expect(surfaces.streams[0]).toBe(stream);
    mounted.unmount();
    await tick();
    expect(surfaces.streams).toHaveLength(0);
  });

  it("a surface its show command makes unavailable here: the body's notice, its kind on the root, and no stream", async () => {
    useCommandsStore.setState({ commands: daemon.commands.map((c) => (c.name === "plugin.hello.show.demo" ? { ...c, available: false } : c)) });
    render(<PluginSurface tab={makeTab("plugin.hello.demo", "Hello Demo")} />);
    await tick();
    expect(surface().dataset.kind).toBe("plugin.hello.demo");
    expect(within(surface()).getByTestId("plugin-unavailable").textContent).toContain("Hello Demo does not apply to this selection.");
    expect(within(surface()).queryByTestId("plugin-opening")).toBeNull();
    expect(surfaces.streams).toEqual([]);
  });

  it("a turned-off plugin's tab: the turned-off notice with Enable, no stream; Enable runs plugin.enable", async () => {
    usePluginsStore.setState(applyPluginEvent(usePluginsStore.getState(), { kind: "snapshot", plugins: [{ ...hello, enabled: false, state: "disabled" }] }));
    // Its commands left with it.
    useCommandsStore.setState({ commands: daemon.commands.filter((c) => !c.name.startsWith("plugin.hello.")) });
    render(<PluginSurface tab={makeTab("plugin.hello.demo", "Hello Demo")} />);
    await tick();
    const notice = within(surface()).getByTestId("plugin-off");
    expect(notice.textContent).toContain("Hello is turned off");
    expect(notice.textContent).toContain("Turn it on to use Hello Demo.");
    expect(within(surface()).queryByTestId("plugin-unavailable")).toBeNull();
    expect(within(surface()).queryByTestId("plugin-opening")).toBeNull();
    expect(surface().textContent).not.toContain("Loading…");
    expect(surfaces.streams).toEqual([]);
    await act(async () => {
      fireEvent.click(within(notice).getByTestId("plugin-enable"));
      await Promise.resolve();
    });
    expect(invocationsOf("plugin.enable").map((i) => i.args)).toEqual([{ plugin: "hello" }]);
  });

  it("just turned on, before its commands re-list: the opening bars, not Not available here; one that cannot load has none either, and says why", async () => {
    usePluginsStore.setState(applyPluginEvent(usePluginsStore.getState(), { kind: "snapshot", plugins: [{ ...hello, enabled: true, state: "running" }] }));
    useCommandsStore.setState({ commands: daemon.commands.filter((c) => !c.name.startsWith("plugin.hello.")) });
    render(<PluginSurface tab={makeTab("plugin.hello.demo", "Hello Demo")} />);
    await tick();
    expect(within(surface()).getByTestId("plugin-opening")).toBeTruthy();
    expect(within(surface()).queryByTestId("plugin-unavailable")).toBeNull();
    expect(within(surface()).queryByTestId("plugin-off")).toBeNull();
    act(() => {
      usePluginsStore.setState(applyPluginEvent(usePluginsStore.getState(), { kind: "snapshot", plugins: [{ ...hello, enabled: true, state: "failed", lastError: "Hello 0.1.0 was made for an older Code Foundry and needs an update" }] }));
    });
    expect(within(surface()).getByTestId("plugin-broken").textContent).toContain("Hello 0.1.0 was made for an older Code Foundry and needs an update");
    expect(surface().textContent).not.toContain("Loading…");
    expect(within(surface()).queryByTestId("plugin-unavailable")).toBeNull();
    expect(surfaces.streams).toEqual([]);
  });

  it("a tab of a surface from before it became a view's built-in, which has no show command: not the opening bars, Not available here", async () => {
    const builtIn: PluginView = { ...hello, enabled: true, state: "running", builtIn: true, surfaces: hello.surfaces.map((s) => (s.id === "demo" ? { ...s, showCommand: "", builtInFor: "pr" } : s)) };
    usePluginsStore.setState(applyPluginEvent(usePluginsStore.getState(), { kind: "snapshot", plugins: [builtIn] }));
    useCommandsStore.setState({ commands: daemon.commands.filter((c) => c.name !== "plugin.hello.show.demo") });
    render(<PluginSurface tab={makeTab("plugin.hello.demo", "Hello Demo")} />);
    await tick();
    expect(within(surface()).getByTestId("plugin-unavailable")).toBeTruthy();
    expect(within(surface()).queryByTestId("plugin-opening")).toBeNull();
    expect(surfaces.streams).toEqual([]);
  });

  it("a surface no installed plugin offers is gone, with no body", () => {
    render(<PluginSurface tab={makeTab("plugin.hello.gone", "Gone")} />);
    expect(screen.getByTestId("plugin-missing").textContent).toContain("The plugin hello is not installed, or no longer offers gone.");
    expect(screen.queryByTestId("plugin-surface")).toBeNull();
  });

  it("before the plugins load, the opening bars", () => {
    usePluginsStore.setState({ loaded: false });
    render(<PluginSurface tab={makeTab("plugin.hello.demo", "Hello Demo")} />);
    expect(screen.getByTestId("plugin-opening")).toBeTruthy();
    expect(screen.queryByTestId("plugin-surface")).toBeNull();
  });
});

describe("a plugin's intents", () => {
  it("sends a direct PR link through the daemon without changing the selected thread", async () => {
    act(() => {
      applyIntent({ kind: "showView", name: "panel.plugin.hello.demo?repo=Owner%2FRepo&number=42" });
    });
    await waitFor(() => {
      expect(invocationsOf("plugin.open")[0]?.args).toEqual({ plugin: "hello", view: "demo", repo: "Owner/Repo", number: "42" });
    });
    expect(useUiStore.getState().selection).toEqual({ kind: "thread", id: "s-3" });
  });

  it("ShowView with a thread opens the surface as a tab linked to that thread", async () => {
    await act(async () => {
      applyIntent({ kind: "showView", name: "panel.plugin.hello.demo?thread=s-4" });
      await layoutSettled();
    });
    const place = tabPlace("thread:s-4");
    expect(place.shown).toBe(true);
    expect(shownTab(place)?.kind ?? place.tabs.at(-1)?.kind).toBe("plugin.hello.demo");
  });

  it("InvokeCommand runs the command through the confirm dialog, naming the plugin; OK runs it confirmed", async () => {
    render(<ConfirmDialog />);
    confirmFirst("plugin.hello.forget", "Forget the remembered word?");
    act(() => {
      applyIntent({ kind: "invokeCommand", name: "plugin.hello.forget", args: {}, context: { ...getUiContext(), activeThreadId: "s-3" }, caller: "plugin:hello" });
    });
    const dialog = await screen.findByTestId("confirm-dialog");
    expect(dialog.textContent).toContain("Forget the remembered word?");
    expect(within(dialog).getByTestId("confirm-caller").textContent).toBe("Asked by Hello");
    fireEvent.click(within(dialog).getByTestId("confirm-ok"));
    await waitFor(() => {
      expect(invocationsOf("plugin.hello.forget").map((i) => [i.confirmed, i.context.activeThreadId])).toEqual([
        [false, "s-3"],
        [true, "s-3"],
      ]);
    });
  });
});

describe("custom plugin pages", () => {
  // A window dialog is lazy (PluginPageBody's WindowPrompt). Imported here, its module is
  // loaded before a test asks for one, which then shows at once instead of after the import.
  beforeAll(async () => {
    await import("./WindowPrompt");
  });
  const messages: Record<string, unknown>[] = [];
  const html = "<p>Custom content</p>";
  const update = (version: number, document = html) => pageAt(version, { html: document, model: { data: "</script>" } });
  function chooseTabItem(tabId: string, name: string) {
    const menu = render(<ContextMenu><ContextMenuTrigger>Test tab</ContextMenuTrigger>
      <ContextMenuContent><PluginTabItems tabId={tabId} /></ContextMenuContent></ContextMenu>);
    fireEvent.contextMenu(screen.getByText("Test tab"));
    fireEvent.click(screen.getByRole("menuitem", { name }));
    menu.unmount();
  }
  function mount() {
    const message = messages.filter((m) => m.type === "mount").at(-1);
    if (typeof message?.id !== "string") throw new Error("missing mount");
    return message.id;
  }
  // An animation frame can deliver a layout packet after any model or
  // reply. Only posts to this mount belong to the document's protocol.
  function lastPost() {
    const id = mount();
    return messages.filter((m) => m.id === id && m.type === "post").at(-1);
  }
  let presses = 0;
  function receive(id: string, data: object, present = false, origin = "null") {
    const packet = { type: "message", origin, json: JSON.stringify({ instance: INSTANCE, ...data }) };
    act(() => {
      // WebKit has opened the document before its page can say anything. Without this the app
      // gives the document up 4 s after the mount, in the middle of a test that takes longer.
      if ("type" in data && data.type === "cf:view:ready") {
        window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id, packet: { type: "ready" } } }));
      }
      window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id, packet, present, press: present ? ++presses : 0 } }));
    });
  }
  function enable() {
    messages.length = 0;
    vi.stubGlobal("webkit", { messageHandlers: { pageViews: { postMessage: (m: Record<string, unknown>) => messages.push(m) } } });
  }
  afterEach(() => { vi.unstubAllGlobals(); });

  it("keeps the PR tab and offers the original on request, page failure, lost permission or removal", async () => {
    enable();
    const panel = { id: "detail", title: "Review", kind: "plugin.hello.detail", provides: "pr", scope: "pr", when: "", icon: "", showCommand: "plugin.hello.show.detail" };
    const installed: PluginView = { ...hello, enabled: true, state: "running", needsConsent: false, surfaces: [panel] };
    const setPlugins = (plugins: PluginView[]) => {
      act(() => { usePluginsStore.setState((s) => applyPluginEvent(s, { kind: "snapshot", plugins })); });
    };
    const choose = (kind: string) => {
      act(() => { useSettingsStore.setState({ snapshot: { values: { "plugins.pull_request_view": kind }, path: "", revision: 1, loadError: "", issues: [], restartPending: [] } }); });
    };
    setPlugins([installed]);
    choose("");
    const original = "Original contents";
    const { unmount } = render(<DefaultView view="pr" target="pr:owner/repo#42" tabId="host-pr">{original}</DefaultView>);
    expect(screen.getByText(original)).toBeTruthy();
    expect(surfaces.streams).toHaveLength(0);
    choose(panel.kind);
    await tick();
    expect(surfaces.streams).toHaveLength(1);
    expect(surfaces.streams[0]?.ref).toMatchObject({ plugin: "hello", surface: "detail", target: "pr:owner/repo#42", context: { activeThreadId: "", activeProjectId: "" } });
    const live: SurfaceUpdateView = { kind: "state", instance: "hello/detail/pr:owner/repo#42", phase: "live", message: "", pluginState: "running" };
    await send(live, { ...update(1), instance: live.instance });
    expect(screen.queryByText(original)).toBeNull();
    expect(screen.queryByTestId("plugin-top")).toBeNull();
    const first = mount();
    expect(screen.queryByRole("button", { name: "Original" })).toBeNull();
    chooseTabItem("host-pr", "Switch to Original");
    expect(messages).toContainEqual({ type: "close", id: first });
    expect(screen.getByText(original)).toBeTruthy();
    chooseTabItem("host-pr", "Show Hello");
    receive(mount(), { type: "cf:view:failed" });
    expect(screen.getByText(original)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry Hello" }));
    await send({ ...live, phase: "failed" });
    expect(screen.getByText(original)).toBeTruthy();
    await send(live);
    expect(screen.queryByText(original)).toBeNull();
    setPlugins([{ ...installed, needsConsent: true }]);
    await tick();
    expect(screen.getByText(original)).toBeTruthy();
    expect(surfaces.streams).toHaveLength(0);
    setPlugins([]);
    expect(screen.getByText(original)).toBeTruthy();
    setPlugins([{ ...installed, surfaces: [{ ...panel, provides: "prs" }] }]);
    expect(screen.getByText(original)).toBeTruthy();
    setPlugins([installed]);
    await tick();
    expect(surfaces.streams).toHaveLength(1);
    unmount();
    await tick();
    expect(surfaces.streams).toHaveLength(0);
    const linked = render(<PanelKeyContext value="thread:s-7"><DefaultView view="pr" target="pr:owner/repo#42" tabId="host-pr">{original}</DefaultView></PanelKeyContext>);
    await tick();
    expect(surfaces.streams[0]?.ref).toMatchObject({ surface: "detail", target: "pr:owner/repo#42", context: { activeThreadId: "s-7", activeProjectId: "" } });
    linked.unmount();
    await tick();
    choose("");
  });

  it("keeps the dashboard independent from the selected thread and PR detail default", async () => {
    const queue = { id: "queue", title: "Queue", kind: "plugin.hello.queue", provides: "prs", scope: "global", when: "", icon: "", showCommand: "plugin.hello.show.queue" };
    const installed: PluginView = { ...hello, enabled: true, state: "running", needsConsent: false, surfaces: [queue] };
    usePluginsStore.setState((s) => applyPluginEvent(s, { kind: "snapshot", plugins: [installed] }));
    useSettingsStore.setState({ snapshot: { values: { "plugins.pull_requests_view": queue.kind, "plugins.pull_request_view": queue.kind }, path: "", revision: 1, loadError: "", issues: [], restartPending: [] } });
    const { unmount } = render(<PanelKeyContext value="thread:s-7">
      <DefaultView view="prs" tabId="host-queue"><div>Original list</div></DefaultView>
      <DefaultView view="pr" target="pr:owner/repo#1" tabId="host-pr"><div>Original detail</div></DefaultView>
    </PanelKeyContext>);
    await tick();
    expect(screen.getByText("Original detail")).toBeTruthy();
    expect(surfaces.streams).toHaveLength(1);
    expect(surfaces.streams[0]?.ref).toMatchObject({ plugin: "hello", surface: "queue", context: { activeThreadId: "" } });
    expect(surfaces.streams[0]?.ref.target).toBeUndefined();
    act(() => { usePluginsStore.setState((s) => applyPluginEvent(s, { kind: "updated", plugin: { ...installed, enabled: false } })); });
    await tick();
    expect(screen.getByText("Original list")).toBeTruthy();
    expect(surfaces.streams).toHaveLength(0);
    unmount();
    useSettingsStore.setState({ snapshot: null });
  });

  it("gives a gallery re-opened with other images one document, once its new page has come", async () => {
    enable();
    const grid = { id: "grid", title: "Grid", kind: "plugin.hello.grid", provides: "file", scope: "file", when: "", icon: "", showCommand: "plugin.hello.show.grid", gallery: true };
    usePluginsStore.setState((s) => applyPluginEvent(s, { kind: "snapshot", plugins: [{ ...hello, enabled: true, state: "running", needsConsent: false, surfaces: [grid] }] }));
    useSettingsStore.setState({ snapshot: { values: { "plugins.file_view": grid.kind }, path: "", revision: 1, loadError: "", issues: [], restartPending: [] } });
    const images = (...paths: string[]) => JSON.stringify(paths.map((path) => ({ path })));
    const mounts = () => messages.filter((m) => m.type === "mount").length;
    const show = async (instance: string) => { await send({ kind: "state", instance, phase: "live", message: "", pluginState: "running" }, { ...update(1), instance }); };
    const { rerender, unmount } = render(<GalleryView tabId="host-g" base="" images={images("/r/a.png", "/r/b.png")} open={undefined} />);
    await tick();
    await show("hello/grid/gallery:host-g@1");
    expect(mounts()).toBe(1);
    rerender(<GalleryView tabId="host-g" base="" images={images("/r/a.png", "/r/b.png", "/r/c.png")} open={undefined} />);
    await tick();
    expect(surfaces.streams).toHaveLength(1);
    // Not the old watch's page in a document of its own first, given up as that watch ends.
    expect(mounts()).toBe(1);
    await show("hello/grid/gallery:host-g@2");
    expect(mounts()).toBe(2);
    unmount();
    useSettingsStore.setState({ snapshot: null });
  });

  describe("a view's built-in", () => {
    // The app's map of built-ins is the daemon's: a plugin it says is one, with the surface it
    // says draws the view. Views is the built-in of "pr" here, Hello a replacement.
    const detail = { id: "detail", title: "Detail", kind: "plugin.views.detail", provides: "pr", builtInFor: "pr", scope: "pr", when: "", icon: "", showCommand: "plugin.views.show.detail" };
    const views: PluginView = { ...hello, name: "views", displayName: "Views", builtIn: true, enabled: true, state: "running", needsConsent: false, lastError: "", surfaces: [detail] };
    const review = { id: "review", title: "Review", kind: "plugin.hello.review", provides: "pr", scope: "pr", when: "", icon: "", showCommand: "plugin.hello.show.review" };
    const replacement: PluginView = { ...hello, enabled: true, state: "running", needsConsent: false, lastError: "", surfaces: [review] };
    const builtInLive: SurfaceUpdateView = { kind: "state", instance: "views/detail/pr:owner/repo#42", phase: "live", message: "", pluginState: "running" };
    const replacementLive: SurfaceUpdateView = { kind: "state", instance: "hello/review/pr:owner/repo#42", phase: "live", message: "", pluginState: "running" };
    const original = "Original contents";
    function setPlugins(plugins: PluginView[]) {
      act(() => { usePluginsStore.setState((s) => applyPluginEvent(s, { kind: "snapshot", plugins })); });
    }
    function choose(kind: string) {
      act(() => { useSettingsStore.setState({ snapshot: { values: { "plugins.pull_request_view": kind }, path: "", revision: 1, loadError: "", issues: [], restartPending: [] } }); });
    }
    const open = () => render(<DefaultView view="pr" target="pr:owner/repo#42" tabId="host-pr">{original}</DefaultView>);
    const watching = () => surfaces.streams.map((st) => st.ref.surface).sort();
    afterEach(() => { choose(""); });

    it("draws the built-in for no choice, and for a choice of the built-in itself", async () => {
      enable();
      setPlugins([views, replacement]);
      choose("");
      const view = open();
      await tick();
      expect(screen.queryByText(original)).toBeNull();
      expect(watching()).toEqual(["detail"]);
      await send({ ...builtInLive }, { ...update(1), instance: builtInLive.instance });
      expect(surface().dataset.builtIn).toBe("");
      expect(screen.queryByTestId("plugin-header")).toBeNull();
      mount();
      choose(detail.kind);
      await tick();
      expect(watching()).toEqual(["detail"]);
      view.unmount();
    });

    it("stands in for a replacement that is off, broken, made for another app or gone, saying why above it", async () => {
      setPlugins([views, replacement]);
      choose(review.kind);
      const view = open();
      await tick();
      expect(watching()).toEqual(["review"]);
      for (const [plugin, notice] of [
        [{ ...replacement, enabled: false, state: "disabled" }, "plugin-off"],
        [{ ...replacement, state: "failed", lastError: "exec format error" }, "plugin-broken"],
        [{ ...replacement, state: "incompatible", needsUpdate: "plugin" }, "plugin-needs-update"],
        [null, "plugin-missing"],
      ] as const) {
        setPlugins(plugin ? [views, plugin] : [views]);
        await tick();
        expect(watching()).toEqual(["detail"]);
        expect(screen.getByTestId(notice)).toBeTruthy();
        expect(screen.queryByText(original)).toBeNull();
      }
      setPlugins([views, replacement]);
      await tick();
      expect(watching()).toEqual(["review"]);
      expect(screen.queryByTestId("plugin-missing")).toBeNull();
      view.unmount();
    });

    it("is what a replacement falls back to, by its name, in the switch, the tab menu and when it goes down", async () => {
      enable();
      setPlugins([views, replacement]);
      choose(review.kind);
      const view = open();
      await tick();
      await send({ ...replacementLive }, { ...update(1), instance: replacementLive.instance });
      const first = mount();
      chooseTabItem("host-pr", "Switch to Built-in");
      expect(messages).toContainEqual({ type: "close", id: first });
      expect(watching()).toEqual(["detail", "review"]);
      chooseTabItem("host-pr", "Show Hello");
      receive(mount(), { type: "cf:view:failed" });
      expect(screen.getByRole("button", { name: "Retry Hello" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Built-in" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Retry Hello" }));
      await send({ ...replacementLive, phase: "plugin-down", pluginState: "crashed" });
      expect(screen.getByTestId("plugin-down").textContent).toContain("Hello crashed");
      expect(watching()).toEqual(["detail", "review"]);
      view.unmount();
    });

    it("keeps the original it replaced one switch away in the tab menu, while the app has it", async () => {
      enable();
      setPlugins([views, replacement]);
      choose("");
      const view = open();
      await tick();
      await send({ ...builtInLive }, { ...update(1), instance: builtInLive.instance });
      const first = mount();
      expect(screen.queryByText(original)).toBeNull();
      chooseTabItem("host-pr", "Switch to Original");
      expect(messages).toContainEqual({ type: "close", id: first });
      expect(screen.getByText(original)).toBeTruthy();
      chooseTabItem("host-pr", "Switch to Built-in");
      expect(screen.queryByText(original)).toBeNull();
      expect(mount()).not.toBe(first);
      view.unmount();
      // Without it, or behind a chosen plugin, there is nothing to switch to.
      const bare = render(<DefaultView view="pr" target="pr:owner/repo#42" tabId="host-bare">{null}</DefaultView>);
      await tick();
      await send({ ...builtInLive }, { ...update(1), instance: builtInLive.instance });
      expect(() => { chooseTabItem("host-bare", "Switch to Original"); }).toThrow();
      bare.unmount();
    });

    it("has the page hand in what was typed a moment ago before it switches to the original", async () => {
      enable();
      setPlugins([views, replacement]);
      choose("");
      const view = open();
      await tick();
      await send({ ...builtInLive }, { ...update(1), instance: builtInLive.instance });
      const first = mount();
      receive(first, { type: "cf:view:ready" });
      receive(first, { type: "cf:view:unheld", on: true });
      expect(isUnheld("host-pr")).toBe(true);
      const asked = () => messages.flatMap(m => m.type === "post" && (m.data as { type?: string } | undefined)?.type === "cf:view:handIn" ? [m.data as { id: number }] : []);
      chooseTabItem("host-pr", "Switch to Original");
      await waitFor(() => { expect(asked()).toHaveLength(1); });
      // The page stays until it answers.
      expect(screen.queryByText(original)).toBeNull();
      receive(first, { type: "cf:view:handedIn", id: asked()[0]?.id, held: true });
      await waitFor(() => { expect(screen.getByText(original)).toBeTruthy(); });
      expect(messages).toContainEqual({ type: "close", id: first });
      expect(useConfirmStore.getState().pending).toBeNull();
      view.unmount();
    });

    it("keeps its page while its stream breaks off with the daemon, as a plugin's: what was typed in it stays", async () => {
      enable();
      setPlugins([views]);
      choose("");
      const view = open();
      await tick();
      await send({ ...builtInLive }, { ...update(1), instance: builtInLive.instance });
      const doc = mount();
      act(() => { drop(new ConnectError("Load failed", Code.Unknown, undefined, undefined, new TypeError("Load failed"))); });
      await tick();
      expect(screen.queryByTestId("builtin-failed")).toBeNull();
      expect(screen.getByTestId("plugin-document")).toBeTruthy();
      expect(messages.filter((m) => m.type === "close")).toEqual([]);
      expect(mount()).toBe(doc);
      view.unmount();
    });

    it("says in a card of the app's when it fails itself: one line, Retry and where else it opens", async () => {
      enable();
      daemon.commands = [...daemon.commands, command("plugin.restart", "Restart Plugin"), command("url.open", "Open URL")];
      setPlugins([views]);
      choose("");
      const view = open();
      await tick();
      await send({ ...builtInLive, phase: "failed", message: "the page's entry is missing" });
      const card = screen.getByTestId("builtin-failed");
      expect(card.textContent).toContain("Detail could not open");
      expect(within(card).getByTestId("builtin-reason").textContent).toBe("the page's entry is missing");
      fireEvent.click(within(card).getByRole("button", { name: "Retry" }));
      fireEvent.click(within(card).getByRole("button", { name: "Open on GitHub" }));
      await waitFor(() => {
        expect(invocationsOf("plugin.restart").map((i) => i.args)).toEqual([{ plugin: "views" }]);
        expect(invocationsOf("url.open").map((i) => i.args)).toEqual([{ url: "https://github.com/owner/repo/pull/42" }]);
      });
      await send(builtInLive, { ...update(2), instance: builtInLive.instance });
      receive(mount(), { type: "cf:view:failed", message: "TypeError: Load failed" });
      expect(screen.getByTestId("builtin-failed").textContent).toContain("The view could not load");
      expect(screen.getByTestId("builtin-reason").textContent).toBe("TypeError: Load failed");
      expect(screen.queryByRole("button", { name: "Built-in" })).toBeNull();
      const before = messages.filter((m) => m.type === "mount").length;
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      expect(screen.queryByTestId("builtin-failed")).toBeNull();
      expect(messages.filter((m) => m.type === "mount").length).toBe(before + 1);
      view.unmount();
    });

    it("gives way to what offers Show once the daemon refuses it the tab's file, though its page was open", async () => {
      enable();
      setPlugins([views]);
      choose("");
      const view = render(<DefaultView view="pr" target="pr:owner/repo#42" tabId="host-pr" notShownView={<p>Show it</p>}>{original}</DefaultView>);
      await tick();
      await send({ ...builtInLive }, { ...update(1), instance: builtInLive.instance });
      expect(surface().dataset.builtIn).toBe("");
      act(() => {
        drop(new ConnectError("this file is shown to a plugin's view only when the user asks for it in its tab", Code.FailedPrecondition, undefined, [{ desc: FileNotShownSchema, value: {} }]));
      });
      await tick();
      expect(screen.getByText("Show it")).toBeTruthy();
      expect(screen.queryByTestId("plugin-surface")).toBeNull();
      view.unmount();
    });
  });

  it("keeps the running package identity in the native mount and out of plugin data", async () => {
    enable();
    await openDemo();
    vi.mocked(pagePreferences).mockResolvedValue({ state: "", shared: "" });
    const entry = "ui/index.html";
    const page = {
      key: entry, title: "Page", html, preferencesId: "binding",
      bundle: { entry, packageSession: "host-only", assets: {} },
    };
    await send(pageAt(2, page));
    const id = mount();
    expect(messages.find(m => m.type === "mount")?.packageSession).toBe("host-only");
    receive(id, { type: "cf:view:ready" });
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot" }); });
    expect(JSON.stringify(lastPost())).not.toContain("host-only");
  });

  it("captures the mounted document with the published theme and read-only state", async () => {
    enable();
    const publish = vi.fn();
    const theme = { id: "day", scheme: "light" as const, vars: { "--cf-surface": "#fafafa" } };
    await openDemo({ theme, publish });
    vi.mocked(pagePreferences).mockClear().mockResolvedValue({ state: '{"pins":["a"]}', shared: "" });
    pageCall.mockClear();
    const page = {
      key: "ui/index.html", title: "Page", html, preferencesId: "binding", actions: ["click"],
      bundle: { entry: "ui/index.html", packageSession: "host-only", assets: {}, reads: ["pr.list"], commands: ["thread.pin"] },
    };
    await send(pageAt(2, page));
    const doc = mount();
    expect(messages.find(m => m.type === "mount")).not.toHaveProperty("packageSession");
    receive(doc, { type: "cf:view:ready" });
    await tick();
    expect(lastPost()?.data).toMatchObject({ capture: true, theme: theme.vars, scheme: "light", state: { pins: ["a"] } });
    receive(doc, { type: "cf:view:remember", state: [] }, true);
    receive(doc, { type: "cf:view:invoke", version: 2, id: 1, command: "thread.pin", args: {} }, true);
    receive(doc, { type: "cf:view:act", version: 2, id: 2, command: "click" }, true);
    expect(pagePreferences).toHaveBeenCalledTimes(1);
    expect(readPluginPage).not.toHaveBeenCalled();
    expect(lastPost()?.data).toMatchObject({ type: "cf:view:response", id: 2, result: { ok: false, code: "unavailable" } });
    receive(doc, asWatch({ version: 2, id: 3, command: "pr.list", args: {} }));
    await tick();
    expect(watchDaemon.started()).toMatchObject([{ id: 3, resource: "pr.list" }]);
    receive(doc, { type: "cf:view:unwatchResource", id: 3 });
    expect(watchDaemon.streams[0]?.signal.aborted).toBe(true);
    publish.mockClear();
    receive(doc, { type: "cf:view:painted", version: 1, overflow: 3, overflowX: 0 });
    receive(doc, { type: "cf:view:painted", version: 2, overflow: -1, overflowX: 0 });
    expect(publish).not.toHaveBeenCalled();
    receive(doc, { type: "cf:view:painted", documentId: "other", version: 2, overflow: 3, overflowX: 17 });
    expect(publish).toHaveBeenCalledWith({ documentId: doc, version: 2, overflow: 3, overflowX: 17 });
    receive(doc, { type: "cf:view:failed", message: "TypeError: Load failed" });
    expect(publish).toHaveBeenLastCalledWith({ error: "the custom page failed to load or render: TypeError: Load failed" });
    // The command that asked for the picture is answered with it. The tab has its own page.
    expect(reportPageErrors).not.toHaveBeenCalled();
  });

  it("takes a pick in its tab's menu as a click in the page", async () => {
    enable();
    const tab = await openDemo();
    vi.mocked(pagePreferences).mockResolvedValue({ state: "", shared: "" });
    const api = pageCall;
    api.mockReset().mockResolvedValue({ ok: true, asked: false, exitCode: 0, message: "done", data: null });
    const page = { key: "ui/index.html", title: "Page", html, preferencesId: "bound",
      bundle: { entry: "ui/index.html", assets: {}, commands: ["thread.pin"] } };
    await send(pageAt(2, page));
    const doc = mount();
    receive(doc, { type: "cf:view:ready" });
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot" }); });
    expect(screen.queryByTestId("plugin-top")).toBeNull();
    expect(screen.queryByRole("button", { name: "Details" })).toBeNull();
    receive(doc, { type: "cf:view:tabMenu", revision: 42, items: [{ id: "pin", label: "Pin thread" }, { id: "link", label: "Copy link", copy: "https://x.test/7" }] });
    const invoke = { type: "cf:view:invoke", version: 2, args: { pinned: true }, command: "thread.pin" };
    receive(doc, { ...invoke, id: 1 });
    expect(api).not.toHaveBeenCalled();
    chooseTabItem(tab.id, "Pin thread");
    expect(lastPost()?.data).toEqual({ type: "cf:view:tabSelected", revision: 42, id: "pin" });
    receive(doc, { ...invoke, id: 2 });
    expect(api).toHaveBeenCalledTimes(1);
    await tick();
    // The app copies, since the click was its own.
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator) as Navigator, { clipboard: { writeText } }));
    vi.stubGlobal("isSecureContext", true);
    onTestFinished(() => { vi.unstubAllGlobals(); });
    chooseTabItem(tab.id, "Copy link");
    expect(writeText).toHaveBeenCalledExactlyOnceWith("https://x.test/7");
    expect(lastPost()?.data).toEqual({ type: "cf:view:tabSelected", revision: 42, id: "link" });
  });

  it("gives the page the window's Save File as a click, and cmd+S in it with its own key press", async () => {
    enable();
    const tab = await openDemo();
    useCommandsStore.setState(({ commands }) => ({ commands: [...commands, { ...command("file.write", "Save File"), keybindings: ["cmd+s"] }] }));
    vi.mocked(pagePreferences).mockResolvedValue({ state: "", shared: "" });
    const api = pageCall;
    api.mockReset().mockResolvedValue({ ok: true, asked: false, exitCode: 0, message: "done", data: null });
    const page = { key: "ui/index.html", title: "Page", html, preferencesId: "bound",
      bundle: { entry: "ui/index.html", assets: {}, commands: ["thread.pin"] } };
    await send(pageAt(2, page));
    const doc = mount();
    receive(doc, { type: "cf:view:ready" });
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot" }); });
    expect(pageSaveOf(tab.id)).toBeUndefined();
    receive(doc, { type: "cf:view:saves", revision: 3 });
    const invoke = { type: "cf:view:invoke", version: 2, args: { pinned: true }, command: "thread.pin" };
    receive(doc, { ...invoke, id: 1 });
    expect(api).not.toHaveBeenCalled();
    act(() => { pageSaveOf(tab.id)?.(); });
    expect(lastPost()?.data).toEqual({ type: "cf:view:save", revision: 3 });
    receive(doc, { ...invoke, id: 2 });
    expect(api).toHaveBeenCalledTimes(1);
    const saves = () => messages.filter(m => m.type === "post" && (m.data as { type?: string } | undefined)?.type === "cf:view:save").length;
    const chord = { type: "cf:chord", key: "s", code: "KeyS", meta: true, ctrl: false, alt: false, shift: false };
    // Posted by the page while the user is not in it.
    receive(doc, chord);
    expect(saves()).toBe(1);
    receive(doc, chord, true);
    expect(saves()).toBe(2);
    expect(lastPost()?.data).toEqual({ type: "cf:view:save", revision: 3 });
    receive(doc, { type: "cf:view:saves", revision: 0 });
    expect(pageSaveOf(tab.id)).toBeUndefined();
    receive(doc, chord, true);
    expect(saves()).toBe(2);
  });

  it("runs the app's chord pressed in a page in full screen once the page has left it, and the page's own Save at once", async () => {
    enable();
    const tab = makeTab("plugin.hello.demo", "Hello Demo");
    render(<ShellPaneContext.Provider value={{ paneId: "pane", focused: true }}><PluginSurface tab={tab} /></ShellPaneContext.Provider>);
    await tick();
    useCommandsStore.setState(({ commands }) => ({ commands: [...commands, { ...command("file.write", "Save File"), keybindings: ["cmd+s"] }] }));
    vi.mocked(pagePreferences).mockResolvedValue({ state: "", shared: "" });
    const page = { key: "ui/index.html", title: "Page", html, preferencesId: "bound", bundle: { entry: "ui/index.html", assets: {}, commands: [] } };
    await send({ kind: "state", instance: INSTANCE, phase: "live", message: "", pluginState: "running" }, pageAt(2, page));
    const doc = mount();
    receive(doc, { type: "cf:view:ready" });
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot" }); });
    receive(doc, { type: "cf:view:saves", revision: 3 });
    // The keys the app replays for the page, as the keymap would hear them.
    const replayed: string[] = [];
    const hear = (e: KeyboardEvent) => { replayed.push(e.key); };
    window.addEventListener("keydown", hear);
    onTestFinished(() => { window.removeEventListener("keydown", hear); });
    const fullscreen = (on: boolean) => {
      act(() => { window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id: doc, packet: { type: "fullscreen", on } } })); });
    };
    const asked = () => messages.filter((m) => m.id === doc && m.type === "windowed").length;
    const chord = (key: string) => ({ type: "cf:chord", key, code: `Key${key.toUpperCase()}`, meta: true, ctrl: false, alt: false, shift: false });

    fullscreen(true);
    receive(doc, chord("s"), true);
    expect(lastPost()?.data).toEqual({ type: "cf:view:save", revision: 3 });
    expect(asked()).toBe(0);
    // cmd+B shows the sidebar, in the window that the page hides until it has left full screen.
    receive(doc, chord("b"), true);
    expect(asked()).toBe(1);
    expect(replayed).toEqual([]);
    fullscreen(false);
    expect(replayed).toEqual(["b"]);
  });

  it("marks its tab while the page has text that Code Foundry does not hold, until it says otherwise or goes", async () => {
    enable();
    const tab = await openDemo();
    vi.mocked(pagePreferences).mockResolvedValue({ state: "", shared: "" });
    const page = { key: "ui/index.html", title: "Page", html, preferencesId: "bound", bundle: { entry: "ui/index.html", assets: {}, commands: [] } };
    await send(pageAt(2, page));
    const doc = mount();
    receive(doc, { type: "cf:view:ready" });
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot" }); });
    expect(isUnheld(tab.id)).toBe(false);
    receive(doc, { type: "cf:view:unheld", on: true });
    expect(isUnheld(tab.id)).toBe(true);
    receive(doc, { type: "cf:view:unheld", on: false });
    expect(isUnheld(tab.id)).toBe(false);
    receive(doc, { type: "cf:view:unheld", on: true });
    expect(isUnheld(tab.id)).toBe(true);
    cleanup();
    expect(isUnheld(tab.id)).toBe(false);
  });

  it("marks its tab as the page's message comes, before a render: a close that the page asks for next finds it", async () => {
    enable();
    const tab = await openDemo();
    vi.mocked(pagePreferences).mockResolvedValue({ state: "", shared: "" });
    const page = { key: "ui/index.html", title: "Page", html, preferencesId: "bound", bundle: { entry: "ui/index.html", assets: {}, commands: [] } };
    await send(pageAt(2, page));
    const doc = mount();
    receive(doc, { type: "cf:view:ready" });
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot" }); });
    const unrendered = (on: boolean) => {
      // Not in act(): nothing renders until the test lets it.
      window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id: doc, packet: { type: "message", origin: "null", json: JSON.stringify({ instance: INSTANCE, type: "cf:view:unheld", on }) }, present: false, press: 0 } }));
    };
    unrendered(true);
    expect(isUnheld(tab.id)).toBe(true);
    unrendered(false);
    expect(isUnheld(tab.id)).toBe(false);
    unrendered(true);
    await act(async () => {});
    expect(isUnheld(tab.id)).toBe(true);
    unrendered(false);
    await act(async () => {});
    expect(isUnheld(tab.id)).toBe(false);
    unrendered(true);
    cleanup();
    expect(isUnheld(tab.id)).toBe(false);
  });

  it("asks the page to hand that text in before a close, and takes its answer", async () => {
    enable();
    const tab = await openDemo();
    vi.mocked(pagePreferences).mockResolvedValue({ state: "", shared: "" });
    const page = { key: "ui/index.html", title: "Page", html, preferencesId: "bound", bundle: { entry: "ui/index.html", assets: {}, commands: [] } };
    await send(pageAt(2, page));
    const doc = mount();
    receive(doc, { type: "cf:view:ready" });
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot" }); });
    receive(doc, { type: "cf:view:unheld", on: true });
    const asked = () => messages.flatMap(m => m.type === "post" && (m.data as { type?: string } | undefined)?.type === "cf:view:handIn" ? [m.data as { id: number }] : []);
    const held = handInFirst([tab.id]);
    await waitFor(() => { expect(asked()).toHaveLength(1); });
    // An answer to another ask says nothing of this one.
    receive(doc, { type: "cf:view:handedIn", id: (asked()[0]?.id ?? 0) + 1, held: false });
    receive(doc, { type: "cf:view:handedIn", id: asked()[0]?.id, held: true });
    expect(await held).toEqual(new Set());
    const unheld = handInFirst([tab.id]);
    await waitFor(() => { expect(asked()).toHaveLength(2); });
    receive(doc, { type: "cf:view:handedIn", id: asked()[1]?.id, held: false });
    expect(await unheld).toEqual(new Set([tab.id]));
  });

  it("anchors window dialogs to a click, takes their yes as one and cancels pending forms", async () => {
    enable();
    await openDemo();
    vi.mocked(pagePreferences).mockResolvedValue({ state: "", shared: "" });
    const page = { key: "ui/index.html", title: "Page", html, preferencesId: "bound",
      bundle: { entry: "ui/index.html", assets: {}, commands: ["thread.pin"] } };
    await send(pageAt(2, page));
    const doc = mount();
    receive(doc, { type: "cf:view:ready" });
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot" }); });
    // What one click allows ends 2 s after an action, and a page that answers no ping is given up
    // after 9 s: neither is what this is about.
    const now = performance.now();
    const clock = vi.spyOn(performance, "now").mockReturnValue(now);
    onTestFinished(() => { clock.mockRestore(); });
    // By the call, since the app's ping can come after any answer.
    const answer = (id: number) => messages.map(m => m.data as { type: string; id: number; result: unknown } | undefined)
      .find(data => data?.type === "cf:view:response" && data.id === id)?.result;
    const dialog = { type: "cf:view:dialog", version: 2, command: "pin",
      args: { spec: { kind: "confirm", title: "Pin this thread?", confirm: "Pin" }, initial: {} } };
    receive(doc, { ...dialog, id: 1 });
    expect(answer(1)).toMatchObject({ ok: false });
    receive(doc, { ...dialog, id: 2, version: 1 }, true);
    expect(answer(2)).toMatchObject({ ok: false });
    receive(doc, { ...dialog, id: 3 }, true);
    const prompt = await screen.findByTestId("plugin-window-dialog");
    expect(prompt.textContent).toContain("Pin this thread?");
    expect(prompt.dataset.theme).toMatch(/^github-(light|dark)$/);
    expect(prompt.style.getPropertyValue("--cf-surface")).toBeTruthy();
    const confirm = within(prompt).getByRole("button", { name: "Pin" });
    expect(confirm.hasAttribute("disabled")).toBe(true);
    await waitFor(() => { expect(confirm.hasAttribute("disabled")).toBe(false); });
    fireEvent.click(confirm);
    await waitFor(() => { expect(answer(3)).toMatchObject({ ok: true }); });
    const api = pageCall;
    api.mockReset().mockResolvedValue({ ok: true, asked: false, exitCode: 0, message: "done", data: null });
    const invoke = { type: "cf:view:invoke", version: 2, command: "thread.pin", args: { pinned: true } };
    receive(doc, { ...invoke, id: 4 });
    receive(doc, { ...invoke, id: 5 });
    expect(api).toHaveBeenCalledTimes(2);
    await tick();
    receive(doc, { ...dialog, id: 6 }, true);
    await screen.findByTestId("plugin-window-dialog");
    receive(doc, { type: "cf:view:cancelInvoke", id: 6 });
    expect(screen.queryByTestId("plugin-window-dialog")).toBeNull();
    // The user's no ends what the click allowed, the page's own cancel does not.
    receive(doc, { ...dialog, id: 7 });
    fireEvent.click(within(await screen.findByTestId("plugin-window-dialog")).getByRole("button", { name: "Cancel" }));
    await waitFor(() => { expect(answer(7)).toMatchObject({ code: "declined" }); });
    await tick();
    receive(doc, { ...invoke, id: 8 });
    expect(answer(8)).toMatchObject({ code: "gesture" });
    expect(api).toHaveBeenCalledTimes(2);
  });

  it("runs several actions from one click, together and one after another, and none of a hidden page", async () => {
    enable();
    await openDemo();
    vi.mocked(pagePreferences).mockResolvedValue({ state: "", shared: "" });
    const page = { key: "ui/index.html", title: "Page", html, preferencesId: "bound", actions: ["click"],
      bundle: { entry: "ui/index.html", assets: {}, commands: ["thread.pin", "thread.rename"] } };
    await send(pageAt(2, page));
    const doc = mount();
    receive(doc, { type: "cf:view:ready" });
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot" }); });
    let now = 10_000;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    const ends: (() => void)[] = [];
    const api = pageCall;
    api.mockReset().mockImplementation(() => new Promise(resolve => {
      ends.push(() => { resolve({ ok: true, asked: false, exitCode: 0, message: "done", data: null }); });
    }));
    const pin = { type: "cf:view:invoke", version: 2, command: "thread.pin", args: { pinned: true } };
    const press = 7;
    const click = (data: object) => {
      const packet = { type: "message", origin: "null", json: JSON.stringify({ instance: INSTANCE, ...data }) };
      act(() => { window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id: doc, packet, present: true, press } })); });
    };
    try {
      click({ ...pin, id: 1, command: "thread.rename", args: { name: "New" } });
      click({ ...pin, id: 2 });
      // The same event of the page twice: the first still runs.
      click({ type: "cf:view:act", id: 3, command: "click", version: 2 });
      click({ type: "cf:view:act", id: 4, command: "click", version: 2 });
      expect(api).toHaveBeenCalledTimes(2);
      await tick();
      expect(surfaces.acts).toHaveLength(1);
      expect(messages.filter(m => m.type === "post").map(m => m.data)).toContainEqual({ type: "cf:view:response", id: 4, result: { ok: false, code: "unavailable", error: "this action is still running" } });
      now += 20_000;
      for (const end of ends.splice(0)) end();
      await tick();
      receive(doc, { ...pin, id: 5 });
      expect(api).toHaveBeenCalledTimes(3);
      for (const end of ends.splice(0)) end();
      await tick();
      now += 2000;
      receive(doc, { ...pin, id: 6 });
      expect(lastPost()?.data).toMatchObject({ id: 6, result: { code: "gesture" } });
      expect(api).toHaveBeenCalledTimes(3);
    } finally {
      clock.mockRestore();
    }
  });

  it("exposes the current actions through Details", async () => {
    enable();
    await openDemo();
    const packet = (version: number, actions: string[]) => pageAt(version, {
      key: "runs", title: "Runs", html, packaged: true, actions, details: { summary: "One queued run", labels: { start: "Start run" } },
    });
    await send(packet(2, ["start"]));
    receive(mount(), { type: "cf:view:failed" });
    expect(screen.getByRole("button", { name: "Details" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("One queued run")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Start run" }));
    await tick();
    expect(surfaces.acts).toMatchObject([{ action: "start", instance: INSTANCE, version: 2 }]);
    await send(packet(3, []));
    expect(screen.queryByRole("button", { name: "Start run" })).toBeNull();
  });

  it("keeps an executable document on model changes and rebinds it on an asset-only save", async () => {
    enable();
    await openDemo();
    const bundle = { entry: "ui/index.html", assets: {} };
    const packet = (version: number, files = bundle) => pageAt(version, { packaged: true, html, model: version, bundle: files });
    await send(packet(2));
    const id = mount();
    receive(id, { type: "cf:view:ready" });
    await send(packet(3));
    expect(mount()).toBe(id);
    expect(lastPost()).toMatchObject({ id, data: { type: "cf:view:snapshot", version: 3, model: 3, actions: ["click"] } });
    await send(packet(3, { ...bundle, assets: { "ui/app.js": { mime: "text/javascript", data: "YQ==" } } }));
    const fresh = mount();
    expect(fresh).not.toBe(id);
    receive(id, { type: "cf:view:act", id: 1, command: "click", version: 3 }, true);
    expect(surfaces.acts).toHaveLength(0);
    receive(fresh, { type: "cf:view:ready" });
    expect(lastPost()).toMatchObject({ id: fresh, data: { type: "cf:view:snapshot", version: 3, model: 3 } });
  });

  it("waits for a replacement package after reconnecting at the same version", async () => {
    enable();
    await openDemo();
    const packet = (data: string) => {
      const assets = { "ui/app.js": { mime: "text/javascript", data } };
      const page = { key: "ui/index.html", title: "Page", html, bundle: { entry: "ui/index.html", assets } };
      return pageAt(2, page);
    };
    await send(packet("eA=="));
    const old = mount();
    receive(old, { type: "cf:view:ready" });
    await send(packet("eQ=="));
    const id = mount();
    expect(id).not.toBe(old);
    expect(messages.filter((m) => m.id === id && m.type === "post")).toHaveLength(0);
    receive(id, { type: "cf:view:ready" });
    expect(lastPost()).toMatchObject({ id, type: "post", data: { type: "cf:view:snapshot", version: 2 } });
  });

  /** What a call says that never reached the daemon (src/api/stream.ts, isUnreachable). */
  const unreachable = () => new ConnectError("Load failed", Code.Unknown, undefined, undefined, new TypeError("Load failed"));
  const state = (phase: SurfacePhaseView, pluginState: PluginStateView = "running"): SurfaceUpdateView => ({ kind: "state", instance: INSTANCE, phase, message: "", pluginState });
  /** A page of one run of its plugin. Its files are read anew for each, as a new stream sends them. */
  const pageOfRun = (run: string, version: number, page: Partial<PluginPage> = {}, data = "eA==") => pageAt(version, {
    key: "ui/index.html", html, preferencesId: "binding-" + run, ...page,
    bundle: { entry: "ui/index.html", packageSession: "session-" + run, commands: ["thread.pin"], assets: { "ui/app.js": { mime: "text/javascript", data } } },
  });
  /** The surface's stream breaks off, and its next try meets the daemon again. */
  async function reconnect(): Promise<void> {
    act(() => { drop(unreachable()); });
    await tick();
    expect(surfaces.streams).toHaveLength(0);
  }
  async function retry(): Promise<void> {
    act(() => { wakeAllStreams(); });
    await tick();
    expect(surfaces.streams).toHaveLength(1);
  }

  it.each([["files", {}], ["an executable", { packaged: true }]])("keeps the page of a plugin that is %s while its stream retries, and goes on with it in the next run", async (_kind, kind) => {
    const preferences = vi.mocked(pagePreferences).mockReset().mockResolvedValue({ state: "", shared: "" });
    const api = pageCall.mockReset().mockResolvedValue({ ok: true, asked: false, exitCode: 0, message: "done", data: null });
    enable();
    await openDemo();
    await send(pageOfRun("1", 2, kind));
    const doc = mount();
    receive(doc, { type: "cf:view:ready" });
    await tick();
    const pin = (id: number, version: number) => { receive(doc, { type: "cf:view:invoke", id, version, command: "thread.pin", args: {} }, true); };

    await reconnect();
    expect(screen.queryByTestId("plugin-stream-error")).toBeNull();
    expect(screen.getByTestId("plugin-document")).toBeTruthy();
    pin(1, 2);
    expect(lastPost()?.data).toMatchObject({ id: 1, result: { ok: false, code: "unavailable", error: "Code Foundry's daemon is not reachable." } });
    expect(api).not.toHaveBeenCalled();

    await retry();
    for (const next of [state("plugin-down", "starting"), state("opening"), state("live")]) {
      await send(next);
      expect(screen.getByTestId("plugin-document")).toBeTruthy();
    }
    await send(pageOfRun("2", 1, kind));
    expect(messages.filter((m) => m.type === "mount" || m.type === "close")).toHaveLength(1);
    expect(lastPost()).toMatchObject({ id: doc, data: { type: "cf:view:snapshot", version: 1 } });
    // The document has its values. An old read must not replace them.
    expect(preferences).toHaveBeenCalledTimes(1);
    pin(2, 1);
    expect(api).toHaveBeenCalledWith(expect.objectContaining({ binding: "binding-2", version: 1 }), expect.any(AbortSignal));
    await tick();

    // Later views are of the same run, and leave the document alone as before.
    await send(pageOfRun("2", 2, { ...kind, model: 2 }));
    expect(mount()).toBe(doc);
    expect(lastPost()).toMatchObject({ id: doc, data: { type: "cf:view:snapshot", version: 2, model: 2 } });
    await send(pageOfRun("2", 3, kind, "eQ=="));
    expect(mount()).not.toBe(doc);
  });

  it("opens a new document when the plugin comes back with other files", async () => {
    vi.mocked(pagePreferences).mockReset().mockResolvedValue({ state: "", shared: "" });
    enable();
    await openDemo();
    await send(pageOfRun("1", 1));
    const doc = mount();
    await reconnect();
    await retry();
    await send(state("live"), pageOfRun("2", 1, {}, "eQ=="));
    expect(mount()).not.toBe(doc);
    expect(messages).toContainEqual({ type: "close", id: doc });
  });

  it("gives a page that failed meanwhile another try once the plugin is back", async () => {
    vi.mocked(pagePreferences).mockReset().mockResolvedValue({ state: "", shared: "" });
    enable();
    await openDemo();
    await send(pageOfRun("1", 1));
    await reconnect();
    receive(mount(), { type: "cf:view:failed" });
    expect(screen.queryByTestId("plugin-document")).toBeNull();
    await retry();
    await send(state("live"), pageOfRun("2", 1));
    expect(screen.getByTestId("plugin-document")).toBeTruthy();
  });

  it.each<[string, string, () => Promise<void>]>([
    ["crashed", "plugin-down", () => send(state("plugin-down", "crashed"))],
    ["failed", "plugin-down", () => send(state("plugin-down", "failed"))],
    ["disabled", "plugin-down", () => send(state("plugin-down", "disabled"))],
    ["not responding", "plugin-not-responding", () => send(state("not-responding"))],
    ["without its page", "plugin-failed", () => send(state("failed"))],
    ["removed", "plugin-stream-error", async () => {
      act(() => { drop(new ConnectError("no plugin hello", Code.NotFound)); });
      await tick();
    }],
  ])("says so in place of the page when the plugin comes back %s", async (_how, notice, back) => {
    vi.mocked(pagePreferences).mockReset().mockResolvedValue({ state: "", shared: "" });
    enable();
    await openDemo();
    await send(pageOfRun("1", 1));
    await reconnect();
    await retry();
    await back();
    expect(screen.getByTestId(notice)).toBeTruthy();
    expect(screen.queryByTestId("plugin-document")).toBeNull();
  });

  it("keeps the provider's page, not the app's own view, while its stream retries", async () => {
    vi.mocked(pagePreferences).mockReset().mockResolvedValue({ state: "", shared: "" });
    enable();
    const queue = { id: "demo", title: "Queue", kind: "plugin.hello.demo", provides: "prs", scope: "global", when: "", icon: "", showCommand: "plugin.hello.show.demo" };
    const installed: PluginView = { ...hello, enabled: true, state: "running", needsConsent: false, surfaces: [queue] };
    const setPlugin = (plugin: PluginView) => { act(() => { usePluginsStore.setState((s) => applyPluginEvent(s, { kind: "snapshot", plugins: [plugin] })); }); };
    setPlugin(installed);
    useSettingsStore.setState({ snapshot: { values: { "plugins.pull_requests_view": queue.kind }, path: "", revision: 1, loadError: "", issues: [], restartPending: [] } });
    const { unmount } = render(<DefaultView view="prs" tabId="host-queue">Original list</DefaultView>);
    await tick();
    await send(state("live"), pageOfRun("1", 1));
    await reconnect();
    expect(screen.queryByText("Original list")).toBeNull();
    // The plugins are listed again before the surface's stream is back. One with a process starts first.
    setPlugin({ ...installed, state: "starting" });
    await tick();
    expect(screen.queryByText("Original list")).toBeNull();
    await retry();
    await send(state("live"), pageOfRun("2", 1));
    expect(screen.queryByText("Original list")).toBeNull();
    setPlugin(installed);
    expect(messages.filter((m) => m.type === "mount" || m.type === "close")).toHaveLength(1);
    await send(state("plugin-down", "crashed"));
    expect(screen.getByText("Original list")).toBeTruthy();
    unmount();
    useSettingsStore.setState({ snapshot: null });
  });

  it("keeps a dialog's draft over a new run of its plugin", async () => {
    vi.mocked(pagePreferences).mockReset().mockResolvedValue({ state: "", shared: "" });
    enable();
    await openDemo();
    const dialog = { type: "cf:view:dialog", command: "dialogs.open",
      args: { spec: { id: "review", kind: "compose", title: "Review", confirm: "Submit", draftContext: "PR #42" }, initial: {} } };
    const box = async () => await screen.findByRole<HTMLTextAreaElement>("textbox");
    const review = async (run: string, id: number) => {
      await send(pageOfRun(run, 1));
      receive(mount(), { type: "cf:view:ready" });
      await tick();
      receive(mount(), { ...dialog, id, version: 1 }, true);
      return box();
    };
    const text = await review("1", 1);
    expect(text.value).toBe("");
    fireEvent.change(text, { target: { value: "Half a review" } });
    const old = mount();
    // A restart of the plugin alone: the stream stays, and the page is of another run.
    await send(state("plugin-down", "crashed"), state("live"));
    expect(screen.queryByRole("textbox")).toBeNull();
    expect((await review("2", 2)).value).toBe("Half a review");
    expect(mount()).not.toBe(old);
  });

  it("shows Details on hosts without a dedicated view", async () => {
    await openDemo();
    await send(update(2));
    expect(screen.getByText("Compare")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Click me" }));
    await tick();
    expect(surfaces.acts).toMatchObject([{ instance: INSTANCE, version: 2, action: "click", context: { activeThreadId: "s-3" } }]);
    expect(document.querySelector("iframe")).toBeNull();
  });

  it("delivers data separately, keeps the document across updates, and only acts on a current, present button key", async () => {
    enable();
    await openDemo();
    await send(update(2));
    const id = mount();
    const doc = String(messages.find((m) => m.type === "mount")?.srcDoc);
    expect(doc).toContain("default-src 'none'");
    expect(doc).toContain('"@cf/view":"cf-sdk://v1/view.js"');
    expect(doc).toContain('"@cf/ui":"cf-sdk://v1/ui.js"');
    expect(doc).not.toContain("cf-package:");
    expect(doc.endsWith(html)).toBe(true);
    expect(doc).not.toContain('"data"');
    expect(document.querySelector("iframe")).toBeNull();
    expect(screen.queryByText("Custom content")).toBeNull();
    const click = { type: "cf:view:act", id: 7, command: "click", version: 2 };
    receive(id, click, true);
    receive(id, { type: "cf:view:ready" });
    expect(lastPost()).toMatchObject({ type: "post", data: { type: "cf:view:snapshot", version: 2, actions: ["click"], model: { data: "</script>" } } });
    receive(id, click, false);
    receive(id, click, true, "https://example.org");
    receive(id, { ...click, command: "greet" }, true);
    receive(id, { ...click, version: 1 }, true);
    expect(surfaces.acts).toHaveLength(0);
    expect(invocationsOf("plugin.hello.greet")).toHaveLength(0);
    receive(id, { ...click, action: "forget", value: "bad", context: {} }, true);
    await tick();
    expect(surfaces.acts).toMatchObject([{ action: "click", instance: INSTANCE, version: 2, context: { activeThreadId: "s-3" } }]);
    expect(surfaces.acts[0]).not.toHaveProperty("value");
    expect(messages).toContainEqual({ type: "post", target: "*", id, data: { type: "cf:view:response", id: 7, result: { ok: true, data: null } } });
    await send(update(3));
    expect(mount()).toBe(id);
    expect(lastPost()?.data).toMatchObject({ version: 3 });
    receive(id, click, true);
    await send({ kind: "state", instance: INSTANCE, phase: "plugin-down", message: "", pluginState: "failed" });
    expect(screen.queryByTestId("plugin-document")).toBeNull();
    expect(screen.getByTestId("plugin-down")).toBeTruthy();
    receive(id, { ...click, version: 3 }, true);
    expect(surfaces.acts).toHaveLength(1);
  });

  function native(id: string, type: "ready" | "failed") {
    act(() => { window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id, packet: { type } } })); });
  }

  it("releases a crashed WebKit document and restores its draft in a fresh one", async () => {
    enable();
    await openDemo();
    await send(update(2));
    const id = mount();
    receive(id, { type: "cf:view:ready" });
    receive(id, { type: "cf:view:draft", state: { filter: "Working" } });
    native(id, "failed");
    expect(messages).toContainEqual({ type: "close", id });
    fireEvent.click(screen.getByRole("button", { name: "Retry Compare" }));
    const fresh = mount();
    expect(fresh).not.toBe(id);
    native(id, "failed");
    receive(id, { type: "cf:view:act", command: "click", version: 2, id: 1 }, true);
    expect(surfaces.acts).toHaveLength(0);
    receive(fresh, { type: "cf:view:ready" });
    expect(lastPost()?.data).toMatchObject({ draft: { filter: "Working" } });
  });

  it("probes a running document only in the foreground and releases a stalled view", async () => {
    enable();
    await openDemo();
    await send(update(2));
    const id = mount();
    native(id, "ready");
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    vi.useFakeTimers();
    try {
      const advance = (ms: number) => { act(() => { vi.advanceTimersByTime(ms); }); };
      receive(id, { type: "cf:view:ready" });
      advance(3000);
      expect(lastPost()?.data).toEqual({ type: "cf:view:ping", id: 1 });
      receive(id, { type: "cf:view:pong", id: 1 });
      advance(3000);
      expect(lastPost()?.data).toEqual({ type: "cf:view:ping", id: 2 });
      hidden.mockReturnValue(true);
      advance(30000);
      expect(lastPost()?.data).toEqual({ type: "cf:view:ping", id: 2 });
      hidden.mockReturnValue(false);
      advance(3000);
      expect(lastPost()?.data).toEqual({ type: "cf:view:ping", id: 3 });
      receive(id, { type: "cf:view:pong", id: 2 });
      advance(6000);
      await act(async () => { push([update(3)]); await vi.advanceTimersByTimeAsync(0); });
      expect(screen.getByTestId("plugin-document")).toBeTruthy();
      advance(3000);
      expect(screen.getByText("Custom view stopped responding")).toBeTruthy();
      expect(messages).toContainEqual({ type: "close", id });
      expect(screen.getByRole("heading", { name: "Compare" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Retry Compare" }));
      expect(mount()).not.toBe(id);
      receive(mount(), { type: "cf:view:ready" });
      expect(lastPost()?.data).toMatchObject({ version: 3 });
    } finally {
      hidden.mockRestore();
      vi.useRealTimers();
    }
  });

  it("falls back when the wrapper loads but the document never answers, even with live updates", async () => {
    enable();
    await openDemo();
    vi.useFakeTimers();
    try {
      await act(async () => { push([update(2)]); await vi.advanceTimersByTimeAsync(0); });
      const id = mount();
      act(() => {
        window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id, packet: { type: "ready" } } }));
        vi.advanceTimersByTime(3000);
      });
      await act(async () => { push([update(3)]); await vi.advanceTimersByTimeAsync(0); });
      expect(surface().dataset.version).toBe("3");
      expect(mount()).toBe(id);
      act(() => { vi.advanceTimersByTime(2100); });
      expect(screen.getByText("Custom view failed")).toBeTruthy();
      expect(screen.getByTestId("page-failure").textContent).toBe("The page was not ready after 5 seconds. A script in it may not have finished.");
      expect(screen.getByRole("heading", { name: "Compare" })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the placeholder over a document that waits for a remote script instead of failing it", async () => {
    enable();
    await openDemo();
    vi.useFakeTimers();
    try {
      await act(async () => { push([update(2)]); await vi.advanceTimersByTimeAsync(0); });
      const id = mount();
      act(() => { window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id, packet: { type: "ready" } } })); });
      receive(id, { type: "cf:view:loading" });
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      expect(screen.queryByText("Custom view failed")).toBeNull();
      expect(screen.getByRole("status", { name: "Loading view" })).toBeTruthy();
      receive(id, { type: "cf:view:ready" });
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(screen.queryByRole("status", { name: "Loading view" })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a page up after a failure it survived, and lists it on a dev plugin or beside Details", async () => {
    enable();
    const setDev = (dev: boolean) => { act(() => { usePluginsStore.setState(s => applyPluginEvent(s, { kind: "snapshot", plugins: [{ ...hello, dev }] })); }); };
    const tab = await openDemo();
    vi.mocked(pagePreferences).mockResolvedValue({ state: "", shared: "" });
    const page = { key: "custom", title: "Tracker", html, preferencesId: "bound", details: { summary: "", labels: {} }, bundle: { entry: "ui/index.html", assets: {} } };
    await send(pageAt(2, page));
    const doc = mount();
    receive(doc, { type: "cf:view:ready" });
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot" }); });
    receive(doc, { type: "cf:view:error", kind: "rejection", message: "TypeError: Load failed", where: "" });
    expect(screen.queryByText("Custom view failed")).toBeNull();
    expect(screen.getByTestId("plugin-document")).toBeTruthy();
    expect(screen.queryByTestId("page-errors")).toBeNull();
    setDev(true);
    fireEvent.click(screen.getByRole("button", { name: "1 page error" }));
    expect(screen.getByTestId("page-error").textContent).toContain("TypeError: Load failed");
    expect(screen.queryByTestId("page-errors-ask")).toBeNull();
    setDev(false);
    expect(screen.queryByTestId("page-errors")).toBeNull();
    chooseTabItem(tab.id, "Plugin details");
    expect(screen.getByTestId("page-errors")).toBeTruthy();
    chooseTabItem(tab.id, "Show Tracker");
    expect(screen.queryByTestId("page-errors")).toBeNull();
  });

  it("fetches for the live document with the shell's binding, and stops when it leaves", async () => {
    enable();
    await openDemo();
    vi.mocked(pagePreferences).mockResolvedValue({ state: "", shared: "" });
    const fetch = vi.mocked(documentFetch).mockReset().mockReturnValue(new Promise(() => {}));
    const page = { key: "custom", title: "Tracker", html, preferencesId: "bound", bundle: { entry: "ui/index.html", assets: {} } };
    await send(pageAt(2, page));
    const doc = mount();
    const args = { url: "https://api.test/", method: "GET", headers: {}, body: "", timeout: 1000 };
    const msg = { type: "cf:view:fetch", id: 1, args, binding: "forged" };
    receive(doc, msg);
    expect(fetch).not.toHaveBeenCalled();
    receive(doc, { type: "cf:view:ready" });
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot" }); });
    receive(doc, msg, false, "https://api.test");
    expect(fetch).not.toHaveBeenCalled();
    receive(doc, msg);
    expect(fetch).toHaveBeenCalledWith({ instance: INSTANCE, binding: "bound" }, expect.objectContaining({ url: args.url }), expect.any(AbortSignal));
    cleanup();
    expect(fetch.mock.calls[0]?.[2].aborted).toBe(true);
  });

  it("uses the live binding and a fresh gesture for a secure credential sheet", async () => {
    enable();
    await openDemo();
    vi.mocked(pagePreferences).mockResolvedValue({ state: "", shared: "" });
    const edit = vi.mocked(pageCredential).mockReset().mockResolvedValue({ ok: true, data: { saved: true } });
    const page = { key: "custom", title: "Tracker", html, preferencesId: "bound",
      bundle: { entry: "ui/index.html", assets: {} } };
    await send(pageAt(2, page));
    const doc = mount();
    receive(doc, { type: "cf:view:ready" });
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot" }); });
    const msg = { type: "cf:view:credential", id: 1, command: "tracker", args: {}, version: 2, binding: "forged" };
    receive(doc, msg);
    receive(doc, { ...msg, version: 1 }, true);
    receive(doc, { ...msg, command: "other/key" }, true);
    receive(doc, { ...msg, args: { value: "from-page" } }, true);
    expect(edit).not.toHaveBeenCalled();
    receive(doc, { ...msg, type: "cf:view:credentialStatus" });
    await tick();
    expect(edit).toHaveBeenCalledWith(doc, INSTANCE, "bound", "tracker", false, expect.any(AbortSignal), undefined);
    const origin = "https://api.test";
    receive(doc, { ...msg, id: 2, args: { origin } }, true);
    await tick();
    expect(edit).toHaveBeenCalledWith(doc, INSTANCE, "bound", "tracker", true, expect.any(AbortSignal), origin);
    const get = vi.mocked(credentialFetch).mockReset().mockResolvedValue({ ok: true, data: { body: "[]", status: 200, statusText: "200 OK", url: "https://api.test/issues", headers: {} } });
    expect(lastPost()?.data).toEqual({ type: "cf:view:response", id: 2, result: { ok: true, data: { saved: true } } });
    const url = origin + "/issues";
    const read = { ...msg, id: 3, type: "cf:view:credentialFetch", args: { url } };
    receive(doc, { ...read, args: { url, headers: {} } });
    expect(get).not.toHaveBeenCalled();
    receive(doc, read);
    await tick();
    expect(get).toHaveBeenCalledWith({ instance: INSTANCE, binding: "bound" }, "tracker", url, expect.any(AbortSignal));
  });

  it("binds backend input to the live document and requires a gesture and a declared request", async () => {
    enable();
    await openDemo();
    vi.mocked(pagePreferences).mockResolvedValue({ state: "", shared: "" });
    const backend = vi.mocked(requestPageBackend);
    backend.mockReset().mockResolvedValueOnce({ ok: true, data: { previous: 3 } });
    const page = { key: "status", title: "Counter", html, preferencesId: "bound", packaged: true,
      details: { labels: { count: "Count" }, requests: ["set-count"] }, actions: ["count"],
      bundle: { entry: "ui/index.html", assets: {} } };
    await send(pageAt(2, page));
    const doc = mount();
    receive(doc, { type: "cf:view:ready" });
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot", requests: ["set-count"] }); });
    const msg = { type: "cf:view:request", id: 1, command: "set-count", args: { count: 0 }, version: 2, binding: "forged" };
    receive(doc, msg);
    receive(doc, { ...msg, version: 1 }, true);
    receive(doc, { ...msg, command: "count" }, true);
    receive(doc, { ...msg, args: [] }, true);
    expect(backend).not.toHaveBeenCalled();
    receive(doc, msg, true);
    receive(doc, msg, true);
    await tick();
    expect(backend).toHaveBeenCalledTimes(1);
    // The request carries its tab's context, as an act does.
    expect(backend).toHaveBeenCalledWith({ instance: INSTANCE, binding: "bound", version: 2, name: "set-count", inputJson: '{"count":0}', context: expect.objectContaining({ activeThreadId: "s-3" }) as unknown }, expect.any(AbortSignal));
    expect(lastPost()?.data).toEqual({ type: "cf:view:response", id: 1, result: { ok: true, data: { previous: 3 } } });
    backend.mockImplementationOnce(() => new Promise(() => {}));
    receive(doc, { ...msg, id: 2 }, true);
    receive(doc, { type: "cf:view:cancelInvoke", id: 2 });
    expect(backend.mock.calls[1]?.[1].aborted).toBe(true);
  });

  it("binds resource subscriptions in the shell and cancels only the matching request", async () => {
    enable();
    const demoTab = await openDemo();
    vi.mocked(pagePreferences).mockResolvedValue({ state: "", shared: "" });
    const { streams } = watchDaemon;
    watchDaemon.answer = () => ({ refused: false, result: { ok: true, data: { authenticated: false } } });
    const page = { key: "global", title: "Board", html, preferencesId: "current",
      bundle: { entry: "ui/index.html", assets: {}, reads: ["pr.list"], commands: ["thread.archive"] } };
    await send(pageAt(2, page));
    const doc = mount();
    receive(doc, { type: "cf:view:ready" });
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot" }); });
    const msg = { id: 6, command: "pr.list", version: 2, args: {}, binding: "forged" };
    receive(doc, asWatch({ ...msg, command: "thread.archive" }), true);
    receive(doc, asWatch({ ...msg, version: 1 }));
    expect(streams).toEqual([]);
    receive(doc, asWatch(msg));
    receive(doc, asWatch(msg));
    await tick();
    expect(streams).toHaveLength(1);
    expect(streams[0]?.page).toEqual({ instance: INSTANCE, binding: "current", version: 2, tabId: "t-n1" });
    expect(watchDaemon.started()).toEqual([{ id: 6, resource: "pr.list", argsJson: "{}" }]);
    expect(lastPost()?.data).toEqual({ type: "cf:view:resource", values: [{ id: 6, result: { ok: true, data: { authenticated: false } } }] });
    const read = pageCall;
    read.mockClear().mockImplementationOnce(() => new Promise(() => {}));
    receive(doc, { ...msg, type: "cf:view:read", id: 7 });
    receive(doc, { type: "cf:view:cancelRead", id: 7 });
    expect(read.mock.calls[0]?.[1].aborted).toBe(true);
    expect(streams[0]?.signal.aborted).toBe(false);
    receive(doc, { type: "cf:view:unwatchResource", id: 6 });
    expect(streams[0]?.signal.aborted).toBe(true);
    receive(doc, asWatch({ ...msg, id: 8 }));
    await tick();
    chooseTabItem(demoTab.id, "Plugin details");
    expect(streams[1]?.signal.aborted).toBe(true);
  });

  it("refuses what a page asks while it stands in for another tab's in its pane", async () => {
    enable();
    const made = makeTab("plugin.hello.demo", "Host");
    await act(async () => {
      openTab("current", made);
      await layoutSettled();
    });
    const tabId = (findTab("current", made.id) as Tab).id;
    const panel = { id: "detail", title: "Review", kind: "plugin.hello.detail", provides: "pr", scope: "pr", when: "", icon: "", showCommand: "" };
    act(() => { usePluginsStore.setState((s) => applyPluginEvent(s, { kind: "snapshot", plugins: [{ ...hello, enabled: true, state: "running", needsConsent: false, surfaces: [panel] }] })); });
    useSettingsStore.setState({ snapshot: { values: { "plugins.pull_request_view": panel.kind }, path: "", revision: 1, loadError: "", issues: [], restartPending: [] } });
    const box = { x: 0, y: 40, width: 500, height: 400 };
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ ...box, top: box.y, left: box.x, right: box.x + box.width, bottom: box.y + box.height, toJSON: () => ({}) });
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([box] as unknown as DOMRectList);
    const show = (background: boolean) => (
      <ShellPaneContext.Provider value={{ paneId: "pane", tabId, focused: !background, background }}>
        <section data-pane-id="pane">
          <DefaultView view="pr" target="pr:owner/repo#42" tabId={tabId}>Original</DefaultView>
          {/* Another tab of the pane, its plugin's view on its way. */}
          {background && <div data-page-opening="" />}
        </section>
      </ShellPaneContext.Provider>
    );
    const view = render(show(false));
    await tick();
    vi.mocked(pagePreferences).mockResolvedValue({ state: "", shared: "" });
    const instance = "hello/detail/pr:owner/repo#42";
    await send({ kind: "state", instance, phase: "live", message: "", pluginState: "running" },
      { ...pageAt(2, { key: "custom", title: "Review", html, preferencesId: "key", bundle: { entry: "ui/index.html", assets: {}, packageSession: "s-1", commands: ["thread.pin"] } }), instance });
    const doc = mount();
    receive(doc, { type: "cf:view:ready" });
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot" }); });
    await act(() => new Promise<void>((done) => { requestAnimationFrame(() => { requestAnimationFrame(() => { done(); }); }); }));
    view.rerender(show(true));
    await tick();
    expect(document.querySelector("section[data-pane-id]")?.hasAttribute("data-page-standing")).toBe(true);
    expect(messages.filter((m) => m.type === "layout" && m.id === doc).at(-1)).toMatchObject({ w: box.width, blocked: true });
    const api = pageCall.mockClear();
    // Even said as with the user's click: it is not on screen.
    const packet = { type: "message", origin: "null", json: JSON.stringify({ instance, type: "cf:view:invoke", id: 1, version: 2, command: "thread.pin", args: { pinned: true } }) };
    act(() => { window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id: doc, packet, present: true, press: 9 } })); });
    await tick();
    expect(api).not.toHaveBeenCalled();
    expect(messages.filter((m) => m.id === doc && m.type === "post").at(-1)?.data).toMatchObject({ type: "cf:view:response", id: 1, result: { ok: false } });
    view.unmount();
    useSettingsStore.setState({ snapshot: null });
  });

  it("tells the page what kind of failure a read, a watch or an action ended in", async () => {
    enable();
    const tab = makeTab("plugin.hello.demo", "Hello Demo");
    const show = (background: boolean) => (
      <ShellPaneContext.Provider value={{ paneId: "pane", focused: !background, background }}>
        <PluginSurface tab={tab} />
      </ShellPaneContext.Provider>
    );
    render(show(false));
    await tick();
    vi.mocked(pagePreferences).mockResolvedValue({ state: "", shared: "" });
    const page = { key: "custom", title: "Review", html, preferencesId: "key",
      bundle: { entry: "ui/index.html", assets: {}, reads: ["pr.list"], commands: ["thread.pin"] } };
    await send(
      { kind: "state", instance: INSTANCE, phase: "live", message: "", pluginState: "running" },
      pageAt(2, page),
    );
    const doc = mount();
    receive(doc, { type: "cf:view:ready" });
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot" }); });
    const changed = new ConnectError("failed precondition: head changed", Code.InvalidArgument, undefined, [{ desc: PageCallFailureSchema, value: { code: "changed" } }]);
    pageCall.mockReset().mockRejectedValue(changed);
    watchDaemon.answer = () => ({ refused: false, result: { ok: false, error: "offline", code: "unavailable" } });
    interface Answer { id?: number; result?: object }
    const answers = () => messages.filter(m => m.id === doc && m.type === "post").flatMap(m => { const data = m.data as Answer & { values?: Answer[] }; return data.values ?? [data]; });
    const call = async (type: "read" | "watchResource" | "invoke", id: number, name: string, select?: unknown) => {
      const msg = { id, command: name, version: 2, args: {}, ...(select !== undefined && { select }) };
      receive(doc, type === "watchResource" ? asWatch(msg) : { type: `cf:view:${type}`, ...msg }, type === "invoke");
      await tick();
      return answers().filter(m => m.id === id).map(m => m.result);
    };
    expect(await call("read", 1, "pr.list")).toEqual([{ ok: false, code: "changed", error: "head changed" }]);
    expect(await call("watchResource", 2, "pr.list")).toEqual([{ ok: false, error: "offline", code: "unavailable" }]);
    expect(await call("invoke", 3, "thread.pin")).toEqual([{ ok: false, code: "changed", error: "head changed" }]);
    const select = ["headSha"];
    await call("read", 7, "pr.list", select);
    await call("watchResource", 8, "pr.list", select);
    await call("invoke", 9, "thread.pin", select);
    expect(pageCall.mock.calls.map(([request]) => request.select)).toEqual([undefined, undefined, select, undefined]);
    expect(watchDaemon.started().map(watch => watch.select)).toEqual([undefined, select]);
    const unread = { ok: false, code: "invalid", error: "select is a list of paths to fields" };
    expect(await call("read", 10, "pr.list", "headSha")).toEqual([unread]);
    expect(await call("watchResource", 11, "pr.list", [1])).toEqual([unread]);
    const refused = (what: string) => [{ ok: false, code: "invalid", error: `this plugin has no ${what} for its pages` }];
    expect(await call("read", 4, "pr.get")).toEqual(refused('read "pr.get"'));
    expect(await call("watchResource", 5, "pr.get")).toEqual(refused('read "pr.get"'));
    expect(await call("invoke", 6, "thread.archive")).toEqual(refused('action "thread.archive"'));
  });

  it("reads, watches and acts for a page whose backend sends it other models meanwhile", async () => {
    enable();
    await openDemo();
    vi.mocked(pagePreferences).mockResolvedValue({ state: "", shared: "" });
    const api = pageCall.mockReset().mockResolvedValue({ ok: true, asked: false, exitCode: 0, message: "", data: null });
    watchDaemon.answer = () => ({ refused: false, result: { ok: true, data: {} } });
    const model = (version: number) => pageAt(version, { key: "board", html, preferencesId: "bound", packaged: true, model: version,
      actions: ["next"], details: { labels: {}, requests: ["save"] },
      bundle: { entry: "ui/index.html", assets: {}, reads: ["pr.list"], commands: ["thread.pin"] } });
    await send(model(2));
    const doc = mount();
    receive(doc, { type: "cf:view:ready" });
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot", reads: ["pr.list"], commands: ["thread.pin"] }); });
    const call = (type: string, id: number, command: string) => {
      const msg = { id, command, version: 2, args: {} };
      receive(doc, type === "watchResource" ? asWatch(msg) : { type: "cf:view:" + type, ...msg }, true);
    };
    call("watchResource", 1, "pr.list");
    await tick();
    await send(model(3));
    // The page has not drawn the model yet that the window has.
    call("read", 2, "pr.list");
    call("invoke", 3, "thread.pin");
    receive(doc, { type: "cf:view:prefetch", id: 4, command: "pr.list", version: 2, args: {} });
    await tick();
    expect(api.mock.calls.map(([{ command, version, binding }]) => [command, version, binding])).toEqual([["pr.list", 3, "bound"], ["thread.pin", 3, "bound"]]);
    expect(watchDaemon.streams).toHaveLength(1);
    expect(watchDaemon.streams[0]?.signal.aborted).toBe(false);
    // What it asks of its backend is about the model that it shows.
    call("request", 5, "save");
    expect(lastPost()?.data).toMatchObject({ id: 5, result: { ok: false, error: "the plugin has just changed: call again" } });
    receive(doc, { type: "cf:view:act", id: 6, command: "next", version: 2 }, true);
    expect(surfaces.acts).toHaveLength(0);
  });

  it("parks the document without input, suspends reads and resumes the same subscription", async () => {
    enable();
    const tab = makeTab("plugin.hello.demo", "Hello Demo");
    const show = (background: boolean) => (
      <ShellPaneContext.Provider value={{ paneId: "pane", focused: !background, background }}>
        <PluginSurface tab={tab} />
      </ShellPaneContext.Provider>
    );
    const view = render(show(false));
    await tick();
    vi.mocked(pagePreferences).mockResolvedValue({ state: "", shared: "" });
    const { streams } = watchDaemon;
    watchDaemon.answer = () => ({ refused: false, result: { ok: true, data: {} } });
    const page = { key: "custom", title: "Review", html, preferencesId: "key",
      bundle: { entry: "ui/index.html", assets: {}, reads: ["pr.list"], commands: ["thread.pin"] } };
    await send(
      { kind: "state", instance: INSTANCE, phase: "live", message: "", pluginState: "running" },
      pageAt(2, page),
    );
    const id = mount();
    receive(id, { type: "cf:view:ready" });
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot" }); });
    const msg = { type: "cf:view:read", id: 6, command: "pr.list", version: 2, args: {} };
    receive(id, asWatch({ id: 6, command: "pr.list", version: 2, args: {} }));
    await tick();
    vi.useFakeTimers();
    try {
      view.rerender(show(true));
      expect(screen.getByTestId("plugin-document").hasAttribute("data-native-page")).toBe(false);
      expect(messages.filter(m => m.type === "layout").at(-1)).toMatchObject({ id, w: 0, h: 0, blocked: true });
      const api = pageCall.mockClear();
      receive(id, { ...msg, type: "cf:view:invoke", command: "thread.pin", id: 7 }, true);
      vi.mocked(pageCredential).mockClear();
      receive(id, { ...msg, type: "cf:view:credential", command: "tracker", id: 9 }, true);
      expect(pageCredential).not.toHaveBeenCalled();
      receive(id, { ...msg, type: "cf:view:read", id: 8 });
      expect(api).not.toHaveBeenCalled();
      expect(streams[0]?.signal.aborted).toBe(false);
      act(() => { vi.advanceTimersByTime(pageCachePolicy.subscribeMs); });
      expect(streams[0]?.signal.aborted).toBe(true);
      view.rerender(show(false));
      // The next stream opens a task later, with all that the page watches.
      await act(() => vi.advanceTimersByTimeAsync(0));
    } finally {
      vi.useRealTimers();
    }
    await tick();
    expect(mount()).toBe(id);
    expect(screen.getByTestId("plugin-document").dataset.nativePage).toBe("ready");
    expect(streams).toHaveLength(2);
    expect(lastPost()?.data).toMatchObject({ type: "cf:view:resource", values: [{ id: 6 }] });
    view.rerender(show(true));
    await send({ kind: "state", instance: INSTANCE, phase: "plugin-down", message: "", pluginState: "failed" });
    expect(screen.queryByTestId("plugin-document")).toBeNull();
    expect(streams[1]?.signal.aborted).toBe(true);
    expect(messages.at(-1)).toMatchObject({ type: "close", id });
  });

  it("gives a read that meets a hidden tab back to the page, which asks again in view", async () => {
    enable();
    const tab = makeTab("plugin.hello.demo", "Hello Demo");
    const show = (background: boolean) => (
      <ShellPaneContext.Provider value={{ paneId: "pane", focused: !background, background }}>
        <PluginSurface tab={tab} />
      </ShellPaneContext.Provider>
    );
    const view = render(show(false));
    await tick();
    vi.mocked(pagePreferences).mockResolvedValue({ state: "", shared: "" });
    let answer!: (result: Awaited<ReturnType<typeof pageCall>>) => void;
    const api = pageCall.mockReset().mockImplementation(() => new Promise(resolve => { answer = resolve; }));
    vi.mocked(credentialFetch).mockClear();
    vi.mocked(pageCredential).mockClear();
    const page = { key: "custom", title: "Review", html, preferencesId: "key",
      bundle: { entry: "ui/index.html", assets: {}, reads: ["diff.get", "diff.file"], commands: ["thread.pin"] } };
    await send(
      { kind: "state", instance: INSTANCE, phase: "live", message: "", pluginState: "running" },
      pageAt(2, page),
    );
    const id = mount();
    receive(id, { type: "cf:view:ready" });
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot" }); });
    const since = messages.length;
    const told = () => messages.slice(since).filter(m => m.id === id && m.type === "post").map(m => m.data as { type: string; id?: number }).map(m => [m.type.slice("cf:view:".length), m.id]);
    const ask = (seq: number, type: string, command: string, args = {}) => { receive(id, { type: "cf:view:" + type, id: seq, command, version: 2, args }, type === "invoke"); };
    ask(1, "read", "diff.get");
    view.rerender(show(true));
    // What was on its way goes on.
    answer({ ok: true, exitCode: 0, asked: false, message: "", data: null });
    await tick();
    ask(2, "read", "diff.file");
    ask(3, "credentialStatus", "tracker");
    ask(4, "credentialFetch", "tracker", { url: "https://api.test/" });
    ask(5, "invoke", "thread.pin");
    await tick();
    expect(told()).toEqual([["response", 1], ["held", 2], ["held", 3], ["held", 4], ["response", 5]]);
    expect(lastPost()?.data).toMatchObject({ id: 5, result: { ok: false } });
    expect(api).toHaveBeenCalledOnce();
    expect(credentialFetch).not.toHaveBeenCalled();
    expect(pageCredential).not.toHaveBeenCalled();
    view.rerender(show(false));
    await tick();
    expect(told().slice(5)).toEqual([["resume", undefined]]);
    ask(6, "read", "diff.file");
    expect(api).toHaveBeenCalledTimes(2);
    // A page that had nothing to wait for hears nothing.
    view.rerender(show(true));
    view.rerender(show(false));
    await tick();
    expect(told().filter(([type]) => type === "resume")).toHaveLength(1);
  });

  it("continues approved reads across grace, blocks hidden actions and responds to a live pause", async () => {
    enable();
    const tab = makeTab("plugin.hello.demo", "Hello Demo");
    function Dashboard({ hidden, paused = "" }: { hidden: boolean; paused?: string }) {
      useBackgroundPanes("1", paused);
      return (
        <ShellPaneContext.Provider value={{ paneId: "pane", focused: !hidden, background: hidden }}>
          <PluginSurface tab={tab} />
        </ShellPaneContext.Provider>
      );
    }
    const view = render(<Dashboard hidden={false} />);
    await tick();
    vi.mocked(pagePreferences).mockResolvedValue({ state: "", shared: "" });
    const api = pageCall.mockClear().mockResolvedValue({ ok: true, exitCode: 0, asked: false, message: "", data: {} });
    const { streams } = watchDaemon;
    const page = { key: "custom", title: "Dashboard", html, preferencesId: "key",
      bundle: { entry: "ui/index.html", assets: {}, backgroundOwner: "hello", reads: ["pr.list"], commands: ["thread.pin"] } };
    await send(
      { kind: "state", instance: INSTANCE, phase: "live", message: "", pluginState: "running" },
      pageAt(2, page),
    );
    const id = mount();
    receive(id, { type: "cf:view:ready" });
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot" }); });
    const msg = { type: "cf:view:read", id: 10, command: "pr.list", version: 2, args: {} };
    receive(id, asWatch({ id: 10, command: "pr.list", version: 2, args: {} }));
    await tick();
    vi.useFakeTimers();
    try {
      view.rerender(<Dashboard hidden />);
      act(() => { useUiStore.getState().select({ kind: "thread", id: "s-4" }); });
      act(() => { vi.advanceTimersByTime(pageCachePolicy.subscribeMs * 2); });
      expect(mount()).toBe(id);
      expect(streams[0]?.signal.aborted).toBe(false);
      receive(id, { ...msg, type: "cf:view:invoke", command: "thread.pin", id: 11 }, true);
      expect(api).not.toHaveBeenCalled();
      vi.mocked(pageCredential).mockReturnValue(new Promise(() => {}));
      receive(id, { ...msg, type: "cf:view:credentialStatus", command: "tracker", id: 14 });
      expect(pageCredential).toHaveBeenCalledOnce();
      receive(id, { ...msg, type: "cf:view:read", id: 12 });
      expect(api).toHaveBeenCalledOnce();
      view.rerender(<Dashboard hidden paused={listSetting(["hello"])} />);
      expect(streams[0]?.signal.aborted).toBe(true);
      expect(api.mock.calls[0]?.[1].aborted).toBe(true);
      expect(messages.slice(-2).map(m => m.data)).toEqual([{ type: "cf:view:held", id: 14 }, { type: "cf:view:held", id: 12 }]);
      receive(id, { ...msg, type: "cf:view:read", id: 13 });
      expect(api).toHaveBeenCalledOnce();
      expect(lastPost()?.data).toEqual({ type: "cf:view:held", id: 13 });
      view.rerender(<Dashboard hidden />);
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(streams).toHaveLength(2);
      expect(messages.filter(m => m.type === "post").map(m => m.data)).toContainEqual({ type: "cf:view:resume" });
      view.unmount();
      expect(streams[1]?.signal.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["a navigation", "file.open", { path: "/a.go" }], ["a new terminal", "terminal.new", { cwd: "/a" }],
  ])("tells a page how %s went that has covered it, and cancels its other actions", async (_, opens, args) => {
    enable();
    const tab = makeTab("plugin.hello.demo", "Hello Demo");
    const at = (hidden: boolean) => (
      <ShellPaneContext.Provider value={{ paneId: "pane", focused: !hidden, background: hidden }}><PluginSurface tab={tab} /></ShellPaneContext.Provider>
    );
    const view = render(at(false));
    await tick();
    vi.mocked(pagePreferences).mockResolvedValue({ state: "", shared: "" });
    const done = { ok: true, exitCode: 0, asked: false, message: "", data: null };
    let answer!: (result: typeof done) => void;
    const answered = new Promise<typeof done>(resolve => { answer = resolve; });
    const api = pageCall.mockClear().mockReturnValue(answered);
    const page = { key: "custom", title: "Queue", html, preferencesId: "key",
      bundle: { entry: "ui/index.html", assets: {}, backgroundOwner: "hello", reads: [], commands: [opens, "thread.pin"] } };
    await send(
      { kind: "state", instance: INSTANCE, phase: "live", message: "", pluginState: "running" },
      pageAt(2, page),
    );
    const id = mount();
    receive(id, { type: "cf:view:ready" });
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot" }); });
    receive(id, { type: "cf:view:invoke", id: 11, command: opens, version: 2, args }, true);
    await tick();
    receive(id, { type: "cf:view:invoke", id: 12, command: "thread.pin", version: 2, args: { pinned: true } }, true);
    expect(api).toHaveBeenCalledTimes(2);
    view.rerender(at(true));
    expect(lastPost()?.data).toMatchObject({ type: "cf:view:response", id: 12, result: { ok: false, code: "cancelled" } });
    // The daemon has both, and the user hears of the one that the page does not.
    expect(api.mock.calls.map(([, signal]) => signal.aborted)).toEqual([false, false]);
    answer(done);
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:response", id: 11, result: { ok: true, data: null } }); });
  });

  describe.each(["hidden", "closed"])("a page that is %s", where => {
    it.each([
      ["refused", "GitHub refused the merge", { level: "error", title: "Merge Pull Request failed", description: "GitHub refused the merge" }],
      ["done", "Merged #2; kept origin/topic: it is the base branch", { level: "success", title: "Merged #2; kept origin/topic: it is the base branch" }],
      ["done without a word", "", null],
      ["not answered yet", "", null],
    ] as const)("tells the user how an action ended whose page was left: %s", async (how, text, told) => {
      enable();
      useCommandsStore.setState(({ commands }) => ({ commands: [...commands, command("pr.merge", "Merge Pull Request")] }));
      const notice = vi.spyOn(notices, "notify");
      const tab = makeTab("plugin.hello.demo", "Hello Demo");
      const at = (hidden: boolean) => (
        <ShellPaneContext.Provider value={{ paneId: "pane", focused: !hidden, background: hidden }}><PluginSurface tab={tab} /><ConfirmDialog /></ShellPaneContext.Provider>
      );
      const view = render(at(false));
      await tick();
      vi.mocked(pagePreferences).mockResolvedValue({ state: "", shared: "" });
      const done = { ok: true, exitCode: 0, asked: false, message: text, data: null };
      const question = { id: "once", caller: "Hello", title: "Merge Pull Request", message: "Merge #2?", label: "Merge", tone: "success" };
      let end!: () => void;
      pageCall.mockReset().mockResolvedValueOnce({ ...done, message: "", asked: true, question })
        .mockReturnValueOnce(new Promise((resolve, reject) => {
          end = () => { if (how === "refused") reject(new ConnectError(text, Code.FailedPrecondition)); else resolve(done); };
        }));
      const page = { key: "custom", title: "Queue", html, preferencesId: "key",
        bundle: { entry: "ui/index.html", assets: {}, backgroundOwner: "hello", reads: [], commands: ["pr.merge"] } };
      await send({ kind: "state", instance: INSTANCE, phase: "live", message: "", pluginState: "running" }, pageAt(2, page));
      const id = mount();
      receive(id, { type: "cf:view:ready" });
      await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot" }); });
      receive(id, { type: "cf:view:invoke", id: 12, command: "pr.merge", version: 2, args: {} }, true);
      await tick();
      expect(useConfirmStore.getState().pending).toMatchObject({ message: "Merge #2?" });
      if (how !== "not answered yet") act(() => { answerConfirm(true); });
      await tick();
      if (where === "closed") view.unmount();
      else {
        view.rerender(at(true));
        expect(lastPost()?.data).toMatchObject({ type: "cf:view:response", id: 12, result: { ok: false, code: "cancelled" } });
      }
      // A question goes with its page, and nothing ran.
      expect(useConfirmStore.getState().pending).toBeNull();
      const sent = messages.length;
      end();
      await tick();
      await waitFor(() => { expect(pageCall.mock.calls[1]?.[2]).toEqual({ id: "once", allow: how !== "not answered yet" }); });
      expect(notice.mock.calls).toEqual(told ? [[told]] : []);
      expect(messages.slice(sent).filter(m => m.type === "post")).toEqual([]);
    });
  });

  // The daemon holds a plugin's page to no wait after a no (internal/api pageAsker.pressed): the
  // window's press is what keeps the page from asking again on its own.
  it("ends what a click allowed with the user's no to an act's question, and asks again on the next click", async () => {
    enable();
    useCommandsStore.setState(({ commands }) => ({ commands: [...commands, command("pr.merge", "Merge Pull Request")] }));
    render(<ShellPaneContext.Provider value={{ paneId: "pane", focused: true, background: false }}><PluginSurface tab={makeTab("plugin.hello.demo", "Hello Demo")} /><ConfirmDialog /></ShellPaneContext.Provider>);
    await tick();
    vi.mocked(pagePreferences).mockResolvedValue({ state: "", shared: "" });
    const question = { id: "once", caller: "Hello", title: "Merge Pull Request", message: "Merge #2?", label: "Merge", tone: "success" };
    pageCall.mockReset().mockImplementation((_call, _signal, answer) =>
      Promise.resolve(answer ? { ok: true, exitCode: 0, asked: false, message: "", data: null } : { ok: true, exitCode: 0, asked: true, message: "", data: null, question }));
    const page = { key: "custom", title: "Queue", html, preferencesId: "key", bundle: { entry: "ui/index.html", assets: {}, reads: [], commands: ["pr.merge"] } };
    await send({ kind: "state", instance: INSTANCE, phase: "live", message: "", pluginState: "running" }, pageAt(2, page));
    const id = mount();
    receive(id, { type: "cf:view:ready" });
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot" }); });
    const answerTo = (seq: number) => messages.map(m => m.data as { type: string; id: number; result: unknown } | undefined)
      .find(data => data?.type === "cf:view:response" && data.id === seq)?.result;
    const merge = { type: "cf:view:invoke", command: "pr.merge", version: 2, args: {} };
    receive(id, { ...merge, id: 1 }, true);
    await waitFor(() => { expect(useConfirmStore.getState().pending).toMatchObject({ message: "Merge #2?" }); });
    act(() => { answerConfirm(false); });
    await waitFor(() => { expect(answerTo(1)).toMatchObject({ code: "declined" }); });
    expect(pageCall.mock.calls.map(([, , answer]) => answer)).toEqual([undefined, { id: "once", allow: false }]);
    // Without a click since, the page asks nothing more.
    receive(id, { ...merge, id: 2 });
    await waitFor(() => { expect(answerTo(2)).toMatchObject({ code: "gesture" }); });
    expect(pageCall).toHaveBeenCalledTimes(2);
    // The next click asks again, at once.
    receive(id, { ...merge, id: 3 }, true);
    await waitFor(() => { expect(useConfirmStore.getState().pending).toMatchObject({ message: "Merge #2?" }); });
    act(() => { answerConfirm(false); });
    await waitFor(() => { expect(answerTo(3)).toMatchObject({ code: "declined" }); });
  });

  it("says once what an action did whose page closed before it heard", async () => {
    enable();
    await openDemo();
    vi.mocked(pagePreferences).mockResolvedValue({ state: "", shared: "" });
    const notice = vi.spyOn(notices, "notify");
    pageCall.mockReset().mockResolvedValue({ ok: true, asked: false, exitCode: 0, message: "Archived", data: null });
    await send(pageAt(2, { html, preferencesId: "key", bundle: { entry: "ui/index.html", assets: {}, reads: ["thread.list"], commands: ["thread.archive"] } }));
    const doc = mount();
    receive(doc, { type: "cf:view:ready" });
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot" }); });
    watchDaemon.answer = () => ({ refused: false, result: { ok: true, data: "old" } });
    receive(doc, asWatch({ id: 1, version: 2, command: "thread.list", args: {} }));
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:resource" }); });
    // Its answer waits for what the page watches, and the tab goes meanwhile.
    watchDaemon.settle = () => new Promise(() => {});
    receive(doc, { type: "cf:view:invoke", id: 2, version: 2, command: "thread.archive", args: {} }, true);
    await tick();
    expect(notice).not.toHaveBeenCalled();
    cleanup();
    await waitFor(() => { expect(notice.mock.calls).toEqual([[{ level: "success", title: "Archived" }]]); });
    await tick();
    expect(notice).toHaveBeenCalledOnce();
  });

  it("allows background reads, requires a gesture for mutations and tells a page that went nothing", async () => {
    enable();
    const demoTab = await openDemo();
    vi.mocked(pagePreferences).mockResolvedValue({ state: "", shared: "" });
    const api = pageCall;
    const result = { ok: true, asked: false, exitCode: 0, message: "found", data: { id: "s-3" } };
    api.mockResolvedValue(result);
    const page = {
      key: "ui/index.html", title: "Page", html, preferencesId: "key",
      bundle: { entry: "ui/index.html", assets: {}, reads: ["thread.list"], commands: ["thread.pin"] },
    };
    await send(pageAt(2, page));
    const doc = mount();
    receive(doc, { type: "cf:view:ready" });
    await waitFor(() => {
      expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot", reads: ["thread.list"], commands: ["thread.pin"] });
    });
    expect(lastPost()?.data).not.toHaveProperty("binding");
    const read = { type: "cf:view:read", id: 1, version: 2, command: "thread.list", args: {}, binding: "other" };
    receive(doc, read);
    await tick();
    expect(api).toHaveBeenCalledWith({ instance: INSTANCE, binding: "key", version: 2, command: "thread.list", argsJson: "{}", readOnly: true, tabId: "t-n1" }, expect.any(AbortSignal));
    expect(lastPost()?.data).toEqual({ type: "cf:view:response", id: 1, result: { ok: true, message: "found", data: { id: "s-3" } } });
    const pin = { type: "cf:view:invoke", id: 2, version: 2, command: "thread.pin", args: { pinned: true }, approved: true, confirmationId: "forged" };
    receive(doc, pin);
    receive(doc, { ...pin, type: "cf:view:read" }, true);
    receive(doc, { ...pin, command: "thread.rename" }, true);
    receive(doc, { ...pin, version: 1 }, true);
    expect(api).toHaveBeenCalledTimes(1);
    expect(lastPost()?.data).toMatchObject({ id: 2, result: { ok: false } });
    let finish!: (reply: typeof result) => void;
    api.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    receive(doc, pin, true);
    receive(doc, pin, true);
    expect(api).toHaveBeenCalledTimes(2);
    expect(api).toHaveBeenLastCalledWith({ instance: INSTANCE, binding: "key", version: 2, readOnly: false, command: "thread.pin", argsJson: '{"pinned":true}', tabId: "t-n1" }, expect.any(AbortSignal));
    // The page's yes goes along with an action, never with a read.
    receive(doc, { ...pin, id: 3, yes: true }, true);
    receive(doc, { ...read, id: 4, yes: true });
    expect(api.mock.calls.slice(2).map(([req]) => req.yes)).toEqual([true, undefined]);
    api.mockReturnValueOnce(new Promise(() => {}));
    receive(doc, { ...read, id: 5 });
    const aborted = () => [1, api.mock.calls.length - 1].map(n => api.mock.calls[n]?.[1].aborted);
    expect(aborted()).toEqual([false, false]);
    chooseTabItem(demoTab.id, "Plugin details");
    // The action goes on, and the read ends.
    expect(aborted()).toEqual([false, true]);
    const sent = messages.length;
    finish(result);
    await tick();
    expect(messages.slice(sent).filter(m => m.type === "post")).toEqual([]);
  });

  it("waits for saved preferences, coalesces edits and keeps drafts and scroll off disk", async () => {
    const api = vi.mocked(pagePreferences);
    let read!: (json: string) => void;
    let write!: (json: string) => void;
    type Kept = Awaited<ReturnType<typeof pagePreferences>>;
    api.mockReset()
      .mockReturnValueOnce(new Promise<Kept>(resolve => { read = (state) => { resolve({ state, shared: "" }); }; }))
      .mockReturnValueOnce(new Promise<Kept>(resolve => { write = (state) => { resolve({ state, shared: "" }); }; }))
      .mockResolvedValue({ state: "", shared: "" });
    enable();
    const tab = await openDemo();
    const bound = (version: number, preferencesId = "binding") => pageAt(version, { preferencesId });
    await send(bound(2));
    const first = mount();
    receive(first, { type: "cf:view:ready" });
    expect(screen.getByTestId("plugin-document").dataset.nativePage).toBe("blocked");
    expect(messages.some(m => m.type === "post")).toBe(false);
    expect(api).toHaveBeenCalledWith(INSTANCE, "binding", {}, expect.any(AbortSignal));
    read('[3]');
    await tick();
    expect(lastPost()?.data).toMatchObject({ state: [3], draft: null });
    const draft = { filter: "only mine", comment: "🧪".repeat(65536), review: "\u0001".repeat(65536) };
    receive(first, { type: "cf:view:draft", state: draft });
    receive(first, { type: "cf:view:draft", state: "é".repeat(400 * 1024) });
    receive(first, { type: "cf:view:scroll", x: 0, y: 200 });
    for (const n of [4, 5, 6]) receive(first, { type: "cf:view:remember", state: [n] });
    receive(first, { type: "cf:view:remember", state: "é".repeat(4096) });
    await send(bound(3));
    expect(lastPost()?.data).toMatchObject({ state: [6], version: 3 });
    expect(api).toHaveBeenCalledTimes(2);
    expect(api).toHaveBeenLastCalledWith(INSTANCE, "binding", { state: "[4]" });
    chooseTabItem(tab.id, "Plugin details");
    fireEvent.click(screen.getByRole("button", { name: "Compare" }));
    receive(mount(), { type: "cf:view:ready" });
    await tick();
    expect(lastPost()?.data).toMatchObject({ state: [6], draft, scroll: { x: 0, y: 200 } });
    write("");
    await tick();
    // The second document's read, then the edits that waited for the first write.
    expect(api).toHaveBeenCalledTimes(4);
    expect(api).toHaveBeenLastCalledWith(INSTANCE, "binding", { state: "[6]" });
    const old = mount();
    await send(bound(4, "replacement"));
    expect(mount()).not.toBe(old);
    receive(old, { type: "cf:view:remember", state: [7] });
    receive(mount(), { type: "cf:view:ready" });
    await tick();
    // Another run of the plugin: the saved values are the daemon's to say, the draft is the tab's.
    expect(lastPost()?.data).toMatchObject({ state: null, draft });
    expect(api).toHaveBeenCalledTimes(5);
  });

  it("shares values between pages of a surface, and tells the page what was kept of its write", async () => {
    const api = vi.mocked(pagePreferences);
    api.mockReset().mockResolvedValue({ state: "", shared: '{"wrap":true}' });
    enable();
    await openDemo();
    await send(pageAt(2, { preferencesId: "binding", bundle: { entry: "ui/index.html", packageSession: "s", assets: {} } }));
    const doc = mount();
    receive(doc, { type: "cf:view:ready" });
    await tick();
    const shared = () => messages.filter((m) => m.id === doc && m.type === "post").map((m) => m.data as Record<string, unknown>).filter((m) => m.type === "cf:view:shared").at(-1);
    expect(shared()).toEqual({ type: "cf:view:shared", values: { wrap: true }, seq: 0 });
    receive(doc, { type: "cf:view:shared", patch: { wrap: false }, seq: 1 });
    expect(shared()).toEqual({ type: "cf:view:shared", values: { wrap: false }, seq: 1 });
    expect(api).toHaveBeenLastCalledWith(INSTANCE, "binding", { shared: '{"wrap":false}' });
    // Another page of the surface.
    act(() => { void changeShared("hello/demo/thread:s-4", "other", { split: "side" }); });
    expect(shared()).toEqual({ type: "cf:view:shared", values: { wrap: false, split: "side" }, seq: 1 });
    // Too large: the page hears what is kept.
    receive(doc, { type: "cf:view:shared", patch: { wrap: "é".repeat(8000) }, seq: 2 });
    expect(shared()).toEqual({ type: "cf:view:shared", values: { wrap: false, split: "side" }, seq: 2 });
  });

  it("offers a retry after a failed read without saving over the previous preferences", async () => {
    const api = vi.mocked(pagePreferences);
    api.mockReset().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ state: "[2]", shared: "" });
    enable();
    await openDemo();
    await send(pageAt(2, { preferencesId: "offline" }));
    const retry = await screen.findByRole("button", { name: "Retry Compare" });
    expect(api).toHaveBeenCalledTimes(1);
    fireEvent.click(retry);
    receive(mount(), { type: "cf:view:ready" });
    await tick();
    expect(lastPost()?.data).toMatchObject({ state: [2] });
    expect(api).toHaveBeenCalledTimes(2);
  });

  it("restores selection after a switch or a failure and ignores messages from a previous document", async () => {
    enable();
    const tab = await openDemo();
    await send(update(2));
    const first = mount();
    receive(first, { type: "cf:view:ready" });
    chooseTabItem(tab.id, "Plugin details");
    expect(messages).toContainEqual({ type: "close", id: first });
    expect(screen.getByRole("heading", { name: "Compare" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Compare" }));
    receive(mount(), { type: "cf:view:failed" });
    expect(screen.getByText("Custom view failed").getAttribute("role")).toBe("status");
    fireEvent.click(screen.getByRole("button", { name: "Retry Compare" }));
    const next = mount();
    expect(next).not.toBe(first);
    receive(first, { type: "cf:view:failed" });
    receive(next, { type: "cf:view:ready" });
    expect(lastPost()).toMatchObject({ type: "post", id: next, data: { type: "cf:view:snapshot", state: null } });
    await send(update(3, "<p>Different document</p>"));
    expect(mount()).not.toBe(next);
    await send(update(4, html));
    expect(screen.getByTestId("plugin-document").dataset.nativePage).toBe("blocked");
    receive(mount(), { type: "cf:view:ready" });
    chooseTabItem(tab.id, "Plugin details");
    await send(update(6));
    expect(screen.queryByTestId("plugin-document")).toBeNull();
    expect(screen.getByRole("button", { name: "Details" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Compare" }));
    expect(screen.getByTestId("plugin-document").dataset.nativePage).toBe("blocked");
  });
});
