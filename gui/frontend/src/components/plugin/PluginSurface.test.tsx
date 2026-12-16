import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { PluginTabItems } from "./PluginTabItems";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Code, ConnectError } from "@connectrpc/connect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageReadFailureSchema } from "@/gen/codefoundry/v1/plugin_pb";
import type { CommandView } from "@/api/command";
import { documentFetch } from "@/api/documentFetch";
import { credentialFetch, pageCredential } from "@/api/pageCredential";
import { callFrontend, getFrontendSnapshot, pagePreferences, reportPageErrors, requestPageBackend, watchFrontendEvents, watchFrontendResource, type PluginView, type SurfaceUpdateView } from "@/api/plugin";
import { ConfirmDialog } from "@/components/confirm/ConfirmDialog";
import { useCommandsStore } from "@/stores/commands";
import { contextKey, getUiContext } from "@/stores/context";
import { applyIntent } from "@/stores/intents";
import { findTab, makeTab, openTab, shownTab, tabPlace, type Tab } from "@/shell/host";
import { applyPluginEvent, usePluginsStore } from "@/stores/plugins";
import { actOnElement, startSurfaceWatch, usePluginSurfacesStore } from "@/stores/pluginSurfaces";
import { useUiStore } from "@/stores/ui";
import { layoutSettled, resetFakeLayout, threadSeed } from "@/test/fakeLayout";
import { confirmFirst, daemon, invocationsOf, resetDaemon } from "@/test/daemonFakes";
import { demoView, type DemoTab } from "@/test/pluginFixtures";
import { push, resetSurfaces, surfaces } from "@/test/pluginSurfaceFakes";
import { seedWorld } from "@/test/projectsWorld";
import { PageCaptureContext, type PageCapture } from "./pageCapture";
import { PanelKeyContext } from "@/shell/panelKeyContext";
import { ShellPaneContext } from "@/shell/paneContext";
import { pageCachePolicy, useBackgroundPanes } from "@/shell/pageCache";
import { PluginSurface } from "./PluginSurface";
import { changeShared } from "./sharedPreferences";
import { DefaultView } from "./DefaultView";
import { useSettingsStore } from "@/stores/settings";

vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
vi.mock("@/api/documentFetch", () => ({ documentFetch: vi.fn() }));
vi.mock("@/api/pageCredential", () => ({ pageCredential: vi.fn(), credentialFetch: vi.fn() }));
vi.mock("@/api/plugin", async (orig) => ({ ...(await orig<typeof import("@/api/plugin")>()), ...(await import("@/test/pluginSurfaceFakes")).surfaceFakes, watchFrontendEvents: vi.fn(), watchFrontendResource: vi.fn(), requestPageBackend: vi.fn(), getFrontendSnapshot: vi.fn(), pagePreferences: vi.fn(), reportPageErrors: vi.fn(() => Promise.resolve()), callFrontend: vi.fn() }));
vi.mock("@/api/layout", async (orig) => (await import("@/test/fakeLayout")).fakeLayoutApi(await orig()));

/**
 * One plugin surface tab over the hello demo's captured views (src/test/pluginFixtures.ts),
 * its WatchSurface faked (src/test/pluginSurfaceFakes.ts): the header, tabs and tab title,
 * acts and command buttons, a log's appended lines, the plugin going down, and the intents
 * a plugin sends (InvokeCommand, ShowView). What the hello plugin answers to an act (its
 * next view) is the plugin's, not the GUI's.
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

async function tick(): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

/** Thread s-3 selected, a tab linked to it showing the hello demo (the layout's tab), the plugin's first view sent. */
async function openDemo(view: DemoTab = "overview", capture: PageCapture | null = null): Promise<Tab> {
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
  await send({ kind: "state", instance: INSTANCE, phase: "live", message: "", pluginState: "running" }, { kind: "view", instance: INSTANCE, version: 1, view: demoView(view), hostRendered: false });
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
const byKey = (testId: string, key: string) => surface().querySelector<HTMLElement>(`[data-testid="${testId}"][data-key="${key}"]`) as HTMLElement;

beforeEach(async () => {
  await resetFakeLayout(threadSeed("s-3"));
  resetDaemon();
  resetSurfaces();
  seedWorld();
  usePluginSurfacesStore.setState({ watches: {}, drafts: {}, resetTokens: {}, collapsed: {}, pending: {} });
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
      await send({ kind: "view", instance: INSTANCE, version: 1, view: demoView("overview"), hostRendered: false });
      return close;
    };
    const answers: ((version: number) => void)[] = [];
    surfaces.answer = () => new Promise((resolve) => { answers.push(resolve); });
    const close = await open();
    const first = actOnElement("tab", "save", { submitOf: "draft" });
    close();
    const closeNext = await open();
    const second = actOnElement("tab", "save");
    answers[0]?.(1);
    expect(await first).toBe(false);
    expect(usePluginSurfacesStore.getState().submitted.draft).toBeUndefined();
    expect(usePluginSurfacesStore.getState().pending.tab?.save).toBeDefined();
    answers[1]?.(1);
    expect(await second).toBe(true);
    expect(usePluginSurfacesStore.getState().pending.tab?.save).toBeUndefined();
    closeNext();
  });

  it("opens live with the view's header and tabs; the tab takes the view's title", async () => {
    const tab = await openDemo();
    expect(within(surface()).getByTestId("plugin-title").textContent).toBe("Hello demo");
    expect(within(surface()).getByTestId("plugin-subline").textContent).toContain("thread s-");
    expect(byKey("plugin-tab", "overview").getAttribute("aria-selected")).toBe("true");
    await act(async () => {
      await layoutSettled();
    });
    expect(findTab("current", tab.id)?.title).toBe("Hello");
    expect(within(surface()).getByTestId("plugin-body")).toBeTruthy();
    // One WatchSurface for the tab, with the panel's thread.
    expect(surfaces.streams.map((s) => [s.ref.plugin, s.ref.surface, s.ref.context.activeThreadId])).toEqual([["hello", "demo", "s-3"]]);
  });

  it("a button sends an act on the version on screen with the panel's thread; a command button runs it there; a destructive one asks in the daemon's words", async () => {
    await openDemo();
    fireEvent.click(byKey("plugin-button", "click"));
    await tick();
    expect(surfaces.acts.map((a) => [a.instance, a.version, a.key, a.context?.activeThreadId])).toEqual([[INSTANCE, 1, "click", "s-3"]]);

    fireEvent.click(byKey("plugin-button", "greet"));
    await tick();
    expect(invocationsOf("plugin.hello.greet").map((i) => [i.args.name, i.context.activeThreadId])).toEqual([["panel", "s-3"]]);

    confirmFirst("plugin.hello.forget", "Forget the remembered word?");
    fireEvent.click(byKey("plugin-button", "forget"));
    const dialog = await screen.findByTestId("confirm-dialog");
    expect(dialog.textContent).toContain("Forget the remembered word?");
    fireEvent.click(within(dialog).getByTestId("confirm-cancel"));
    await tick();
    expect(invocationsOf("plugin.hello.forget").map((i) => i.confirmed)).toEqual([false]);
  });

  it("a tab is a choice sent to the plugin; the log tab draws its tones and the lines the plugin appends", async () => {
    await openDemo();
    fireEvent.click(byKey("plugin-tab", "log"));
    await tick();
    expect(surfaces.acts.at(-1)).toMatchObject({ instance: INSTANCE, version: 1, key: "log" });
    // Read as active while the choice is pending.
    expect(byKey("plugin-tab", "log").getAttribute("aria-selected")).toBe("true");
    // The old tab's nodes are still on screen, and still live: the body says so.
    const body = () => screen.getByTestId("plugin-body");
    expect(body().getAttribute("aria-busy")).toBe("true");
    expect(body().className).toContain("opacity-60");
    await send({ kind: "view", instance: INSTANCE, version: 2, view: demoView("log"), hostRendered: false });
    expect(body().getAttribute("aria-busy")).toBeNull();
    expect(body().className).not.toContain("opacity-60");
    const lint = screen.getAllByTestId("plugin-log")[1] as HTMLElement;
    expect(lint.querySelector('[data-tone="attention"]')?.textContent).toBe("warning: unused variable x");
    expect(lint.querySelector('[data-tone="error"]')?.textContent).toBe("error: missing return");
    fireEvent.click(byKey("plugin-button", "log-start"));
    await tick();
    expect(surfaces.acts.at(-1)).toMatchObject({ version: 2, key: "log-start" });
    const steps = ["fetching sources", "resolving", "compiling", "linking", "testing", "done"];
    await send(...steps.map((s, i): SurfaceUpdateView => ({ kind: "append", instance: INSTANCE, version: 2, key: "build-log", text: `[${String(i + 1)}/6] ${s}\n`, lines: [] })));
    const build = screen.getAllByTestId("plugin-log-box")[0] as HTMLElement;
    expect(build.textContent).toContain("[1/6] fetching sources");
    expect(build.textContent).toContain("[6/6] done");
    expect(build.dataset.lines).toBe("6");
  });

  it("the form checks on the host, keeps its drafts across tabs, submits its values; a stored secret is not echoed", async () => {
    await openDemo("form");
    const form = () => within(surface()).getByTestId("plugin-form");
    const field = (name: string, testId = "plugin-input") => form().querySelector<HTMLInputElement>(`[data-testid="${testId}"][data-name="${name}"]`) as HTMLInputElement;
    const error = (name: string) => form().querySelector(`[data-testid="plugin-field"][data-name="${name}"] [data-testid="plugin-field-error"]`)?.textContent ?? null;
    const save = () => form().querySelector<HTMLElement>('[data-testid="plugin-button"][data-key="f-save"]') as HTMLElement;
    // Required: the host refuses before the plugin hears of it.
    fireEvent.click(save());
    await tick();
    expect(error("name")).toBe("Required");
    expect(surfaces.acts.filter((a) => a.key === "f-save")).toEqual([]);
    fireEvent.change(field("name"), { target: { value: "Ada1" } });
    fireEvent.blur(field("name"));
    expect(error("name")).toBe("Letters and spaces only");
    fireEvent.change(field("name"), { target: { value: "Ada" } });
    // A draft survives a trip to another tab and back (the plugin's views for each).
    await send({ kind: "view", instance: INSTANCE, version: 2, view: demoView("overview"), hostRendered: false });
    await send({ kind: "view", instance: INSTANCE, version: 3, view: demoView("form"), hostRendered: false });
    expect(field("name").value).toBe("Ada");
    fireEvent.change(field("token"), { target: { value: "tok-123" } });
    // Multiple without a style: a dropdown over a checklist.
    fireEvent.click(field("tags", "plugin-select"));
    const options = await screen.findByTestId("plugin-select-options");
    fireEvent.click(options.querySelector('[data-value="b"]') as HTMLElement);
    fireEvent.keyDown(options, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByTestId("plugin-select-options")).toBeNull();
    });
    expect(field("tags", "plugin-select").textContent).toContain("Alpha, Beta");
    fireEvent.click(field("notifyDone", "plugin-toggle"));
    fireEvent.click(save());
    await tick();
    const sent = surfaces.acts.filter((a) => a.key === "f-save");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.values).toMatchObject({ name: "Ada", token: "tok-123", env: "dev", tags: ["a", "b"], notifyFail: true, notifyDone: true });
    // The plugin took it; its next view says the secret is stored: the field is empty again and says so.
    const next = demoView("form");
    const stored = JSON.parse(JSON.stringify(next).replace('"kind":"secret"', '"kind":"secret","hasValue":true')) as typeof next;
    await send({ kind: "view", instance: INSTANCE, version: 4, view: stored, hostRendered: false });
    expect(field("token").value).toBe("");
    expect(field("token").placeholder).toBe("Saved · type to replace");
  });

  it("the layout tab: Enter in the toolbar's search sends it, a chip acts, the footer's Clear acts once enabled and a new reset token drops the draft; another tab has no strips", async () => {
    await openDemo("layout");
    const toolbar = () => within(surface()).getByTestId("plugin-toolbar");
    const footer = () => within(surface()).getByTestId("plugin-footer");
    const input = () => within(toolbar()).getByTestId<HTMLInputElement>("plugin-input");
    expect(input().placeholder).toBe("Filter runs");
    fireEvent.change(input(), { target: { value: "fix" } });
    fireEvent.keyDown(input(), { key: "Enter" });
    await tick();
    expect(surfaces.acts.at(-1)).toMatchObject({ instance: INSTANCE, key: "layout-search", values: { q: "fix" } });
    fireEvent.click(toolbar().querySelector('[data-testid="plugin-chip"][data-key="layout-st-failed"]') as HTMLElement);
    await tick();
    expect(surfaces.acts.at(-1)).toMatchObject({ key: "layout-st-failed" });
    // The plugin's next view: the search it took as the field's value, the failed chip selected, Clear enabled.
    const filtered = demoView("layout");
    const v2 = JSON.parse(
      JSON.stringify(filtered)
        .replace('"placeholder":"Filter runs"', '"placeholder":"Filter runs","value":"fix"')
        .replace('"selected":true,', "")
        .replace('"key":"layout-st-failed",', '"key":"layout-st-failed","selected":true,')
        .replace('"label":"Clear filter","action":{"event":"layout-clear"},"disabled":true', '"label":"Clear filter","action":{"event":"layout-clear"}'),
    ) as typeof filtered;
    await send({ kind: "view", instance: INSTANCE, version: 2, view: v2, hostRendered: false });
    expect(toolbar().querySelector('[data-key="layout-st-failed"]')?.getAttribute("data-selected")).toBe("true");
    expect(input().value).toBe("fix");
    const clear = () => footer().querySelector<HTMLButtonElement>('[data-testid="plugin-button"][data-key="layout-clear"]') as HTMLButtonElement;
    expect(clear().disabled).toBe(false);
    fireEvent.click(clear());
    await tick();
    expect(surfaces.acts.at(-1)).toMatchObject({ key: "layout-clear" });
    // Cleared: the plugin's view with a new reset token for the search drops its draft, Clear disabled again.
    const v3 = JSON.parse(JSON.stringify(demoView("layout")).replace('"resetToken":"0"', '"resetToken":"1"')) as typeof filtered;
    await send({ kind: "view", instance: INSTANCE, version: 3, view: v3, hostRendered: false });
    expect(input().value).toBe("");
    expect(clear().disabled).toBe(true);
    // Another view tab brings its own strips: none.
    await send({ kind: "view", instance: INSTANCE, version: 4, view: demoView("overview"), hostRendered: false });
    expect(within(surface()).queryByTestId("plugin-toolbar")).toBeNull();
    expect(within(surface()).queryByTestId("plugin-footer")).toBeNull();
  });

  it("a plugin that goes down keeps its last view dimmed and offers a restart; back up, it is live", async () => {
    await openDemo();
    await send({ kind: "state", instance: INSTANCE, phase: "plugin-down", message: "", pluginState: "crashed" });

    expect(within(surface()).getByTestId("plugin-down").textContent).toContain("Hello crashed");
    expect(within(surface()).getByTestId("plugin-body").dataset.stale).toBe("true");
    fireEvent.click(within(surface()).getByTestId("plugin-restart"));
    await tick();
    expect(invocationsOf("plugin.restart").map((i) => i.args)).toEqual([{ name: "hello" }]);
    await send({ kind: "state", instance: INSTANCE, phase: "live", message: "", pluginState: "running" });
    expect(within(surface()).queryByTestId("plugin-down")).toBeNull();
    expect(surface().dataset.phase).toBe("live");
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
    await send({ kind: "state", instance: INSTANCE, phase: "live", message: "", pluginState: "running" }, { kind: "view", instance: INSTANCE, version: 1, view: demoView("overview"), hostRendered: false });
    const body = screen.getByTestId("plugin-body");
    for (const selection of [{ kind: "thread", id: "s-4" }, { kind: "none" }, { kind: "thread", id: "s-3" }] as const) {
      await act(async () => {
        useUiStore.getState().select(selection);
        await layoutSettled();
      });
      expect(surfaces.streams).toEqual([stream]);
      expect(screen.getByTestId("plugin-body")).toBe(body);
    }
    const watchKey = Object.keys(usePluginSurfacesStore.getState().watches)[0] ?? "";
    await act(() => actOnElement(watchKey, "save"));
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
    expect(invocationsOf("plugin.enable").map((i) => i.args)).toEqual([{ name: "hello" }]);
  });

  it("just turned on, before its commands re-list: the opening bars, not Not available here; a failed plugin without them says Not available here", async () => {
    usePluginsStore.setState(applyPluginEvent(usePluginsStore.getState(), { kind: "snapshot", plugins: [{ ...hello, enabled: true, state: "running" }] }));
    useCommandsStore.setState({ commands: daemon.commands.filter((c) => !c.name.startsWith("plugin.hello.")) });
    render(<PluginSurface tab={makeTab("plugin.hello.demo", "Hello Demo")} />);
    await tick();
    expect(within(surface()).getByTestId("plugin-opening")).toBeTruthy();
    expect(within(surface()).queryByTestId("plugin-unavailable")).toBeNull();
    expect(within(surface()).queryByTestId("plugin-off")).toBeNull();
    act(() => {
      usePluginsStore.setState(applyPluginEvent(usePluginsStore.getState(), { kind: "snapshot", plugins: [{ ...hello, enabled: true, state: "failed" }] }));
    });
    expect(within(surface()).getByTestId("plugin-unavailable")).toBeTruthy();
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
      expect(invocationsOf("plugin.open")[0]?.args).toEqual({ name: "hello", surface: "demo", repo: "Owner/Repo", number: "42" });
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
  const messages: Record<string, unknown>[] = [];
  const html = "<p>Custom content</p>";
  const update = (version: number, document = html): SurfaceUpdateView => ({
    kind: "view", instance: INSTANCE, version, hostRendered: false,
    view: { ...demoView("overview"), page: { key: "custom", title: "Compare", html: document, model: { data: "</script>" }, actions: ["click"] } },
  });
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
  function receive(id: string, data: object, present = false, origin = "null") {
    const packet = { type: "message", origin, json: JSON.stringify({ instance: INSTANCE, ...data }) };
    act(() => {
      window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id, packet, present } }));
    });
  }
  function enable() {
    messages.length = 0;
    vi.stubGlobal("webkit", { messageHandlers: { pageViews: { postMessage: (m: Record<string, unknown>) => messages.push(m) } } });
  }
  afterEach(() => { vi.unstubAllGlobals(); });

  it("keeps the PR tab and offers the original on request, page failure, lost permission or removal", async () => {
    enable();
    const panel = { id: "detail", title: "Review", kind: "plugin.hello.detail", provides: "pull-request", scope: "pr", when: "", icon: "", showCommand: "plugin.hello.show.detail" };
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
    const { unmount } = render(<DefaultView view="pull-request" target="pr:owner/repo#42" tabId="host-pr">{original}</DefaultView>);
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
    setPlugins([{ ...installed, surfaces: [{ ...panel, provides: "pull-requests" }] }]);
    expect(screen.getByText(original)).toBeTruthy();
    setPlugins([installed]);
    await tick();
    expect(surfaces.streams).toHaveLength(1);
    unmount();
    await tick();
    expect(surfaces.streams).toHaveLength(0);
    const linked = render(<PanelKeyContext value="thread:s-7"><DefaultView view="pull-request" target="pr:owner/repo#42" tabId="host-pr">{original}</DefaultView></PanelKeyContext>);
    await tick();
    expect(surfaces.streams[0]?.ref).toMatchObject({ surface: "detail", target: "pr:owner/repo#42", context: { activeThreadId: "s-7", activeProjectId: "" } });
    linked.unmount();
    await tick();
    choose("");
  });

  it("keeps the dashboard independent from the selected thread and PR detail default", async () => {
    const queue = { id: "queue", title: "Queue", kind: "plugin.hello.queue", provides: "pull-requests", scope: "global", when: "", icon: "", showCommand: "plugin.hello.show.queue" };
    const installed: PluginView = { ...hello, enabled: true, state: "running", needsConsent: false, surfaces: [queue] };
    usePluginsStore.setState((s) => applyPluginEvent(s, { kind: "snapshot", plugins: [installed] }));
    useSettingsStore.setState({ snapshot: { values: { "plugins.pull_requests_view": queue.kind, "plugins.pull_request_view": queue.kind }, path: "", revision: 1, loadError: "", issues: [], restartPending: [] } });
    const { unmount } = render(<PanelKeyContext value="thread:s-7">
      <DefaultView view="pull-requests" tabId="host-queue"><div>Original list</div></DefaultView>
      <DefaultView view="pull-request" target="pr:owner/repo#1" tabId="host-pr"><div>Original detail</div></DefaultView>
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

  it("keeps the running package identity in the native mount and out of plugin data", async () => {
    enable();
    await openDemo();
    vi.mocked(pagePreferences).mockResolvedValue({ state: "", shared: "" });
    const entry = "ui/index.html";
    const page = {
      key: entry, title: "Page", html, preferencesId: "binding",
      bundle: { entry, packageSession: "host-only", assets: {}, events: [] },
    };
    await send({ kind: "view", instance: INSTANCE, version: 2, hostRendered: false, view: { nodes: [], page } });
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
    await openDemo("overview", { theme, publish });
    vi.mocked(pagePreferences).mockClear().mockResolvedValue({ state: '{"pins":["a"]}', shared: "" });
    vi.mocked(getFrontendSnapshot).mockResolvedValue([{ id: "a" }, { id: "b" }]);
    vi.mocked(watchFrontendEvents).mockClear();
    vi.mocked(callFrontend).mockClear();
    const page = {
      key: "ui/index.html", title: "Page", html, preferencesId: "binding", actions: ["click"],
      bundle: { entry: "ui/index.html", packageSession: "host-only", assets: {}, events: ["threads"], reads: ["pr.viewer"], commands: ["thread.pin"] },
    };
    await send({ kind: "view", instance: INSTANCE, version: 2, hostRendered: false, view: { ...demoView("overview"), page } });
    const doc = mount();
    expect(messages.find(m => m.type === "mount")).not.toHaveProperty("packageSession");
    receive(doc, { type: "cf:view:ready" });
    await tick();
    expect(lastPost()?.data).toMatchObject({ capture: true, theme: theme.vars, scheme: "light", state: { pins: ["a"] } });
    receive(doc, { type: "cf:view:watch", source: "threads" });
    await tick();
    expect(watchFrontendEvents).not.toHaveBeenCalled();
    expect(getFrontendSnapshot).toHaveBeenCalledWith(INSTANCE, 2, "binding", "threads", expect.any(AbortSignal));
    expect(lastPost()?.data).toMatchObject({ type: "cf:view:events", source: "threads", events: [{ id: "a" }, { id: "b" }] });
    receive(doc, { type: "cf:view:remember", state: [] }, true);
    receive(doc, { type: "cf:view:invoke", version: 2, id: 1, command: "thread.pin", args: {} }, true);
    receive(doc, { type: "cf:view:act", version: 2, id: 2, key: "click" }, true);
    expect(pagePreferences).toHaveBeenCalledTimes(1);
    expect(callFrontend).not.toHaveBeenCalled();
    expect(lastPost()?.data).toMatchObject({ type: "cf:view:result", id: 2, ok: false });
    const read = vi.mocked(callFrontend);
    read.mockImplementationOnce(() => new Promise(() => {}));
    receive(doc, { type: "cf:view:watchResource", version: 2, id: 3, command: "pr.viewer", args: {} });
    expect(read.mock.calls[0]?.[0]).toMatchObject({ command: "pr.viewer", readOnly: true });
    receive(doc, { type: "cf:view:unwatchResource", id: 3 });
    expect(read.mock.calls[0]?.[1].aborted).toBe(true);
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

  it("starts one feed per granted source, releasing it on unsubscribe and when the page leaves", async () => {
    enable();
    const demoTab = await openDemo();
    const api = vi.mocked(watchFrontendEvents);
    api.mockImplementation(async function* (_instance, _version, _source, signal) {
      yield { snapshot: true, event: { threadList: { snapshot: {} } } };
      await new Promise<void>((resolve) => { signal.addEventListener("abort", () => { resolve(); }, { once: true }); });
    });
    const page = { key: "ui/index.html", title: "Page", html, bundle: { entry: "ui/index.html", assets: {}, events: ["threads"] } };
    await send({ kind: "view", instance: INSTANCE, version: 2, hostRendered: false, view: { ...demoView("overview"), page } });
    const id = mount();
    expect(String(messages.find((m) => m.type === "mount")?.srcDoc)).toContain('<base href="cf-package://bundle/ui/">');
    const watch = { type: "cf:view:watch", source: "threads" };
    receive(id, watch);
    receive(id, { type: "cf:view:ready" });
    receive(id, { ...watch, source: "settings" });
    expect(api).not.toHaveBeenCalled();
    receive(id, watch);
    receive(id, watch);
    await tick();
    expect(api).toHaveBeenCalledTimes(1);
    expect(api.mock.calls[0]?.slice(0, 3)).toEqual([INSTANCE, 2, "threads"]);
    expect(lastPost()?.data).toMatchObject({ type: "cf:view:event", source: "threads", snapshot: true });
    receive(id, { type: "cf:view:unwatch", source: "threads" });
    expect(api.mock.calls[0]?.[3].aborted).toBe(true);
    receive(id, watch);
    chooseTabItem(demoTab.id, "Plugin details");
    expect(api.mock.calls[1]?.[3].aborted).toBe(true);
    expect(screen.getByTestId("plugin-body")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Page" }));
  });

  it("routes a live tab menu pick once, through the usual command checks", async () => {
    enable();
    const tab = await openDemo();
    vi.mocked(pagePreferences).mockResolvedValue({ state: "", shared: "" });
    const api = vi.mocked(callFrontend);
    api.mockReset().mockResolvedValue({ ok: true, asked: false, exitCode: 0, message: "done", data: null });
    const page = { key: "ui/index.html", title: "Page", html, preferencesId: "bound",
      bundle: { entry: "ui/index.html", assets: {}, events: [], commands: ["thread.pin"] } };
    await send({ kind: "view", instance: INSTANCE, version: 2, hostRendered: false, view: { nodes: [], page } });
    const doc = mount();
    receive(doc, { type: "cf:view:ready" });
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot" }); });
    expect(screen.queryByTestId("plugin-top")).toBeNull();
    expect(screen.queryByRole("button", { name: "Details" })).toBeNull();
    receive(doc, { type: "cf:view:tabMenu", revision: 42, items: [{ id: "pin", label: "Pin thread" }] });
    chooseTabItem(tab.id, "Pin thread");
    const pick = lastPost()?.data as { selection: string };
    expect(pick).toMatchObject({ type: "cf:view:tabSelected", revision: 42, id: "pin" });
    expect(pick.selection).toMatch(/^[a-f0-9]{32}$/);
    const invoke = { type: "cf:view:invoke", version: 2, args: { pinned: true }, command: "thread.pin" };
    receive(doc, { ...invoke, id: 1, selection: "fake" });
    expect(api).not.toHaveBeenCalled();
    receive(doc, { ...invoke, id: 2, selection: pick.selection });
    receive(doc, { ...invoke, id: 3, selection: pick.selection });
    expect(api).toHaveBeenCalledTimes(1);
    await tick();
  });

  it("anchors window dialogs to a visible gesture, returns one receipt and cancels pending forms", async () => {
    enable();
    await openDemo();
    vi.mocked(pagePreferences).mockResolvedValue({ state: "", shared: "" });
    const page = { key: "ui/index.html", title: "Page", html, preferencesId: "bound",
      bundle: { entry: "ui/index.html", assets: {}, events: [], commands: ["thread.pin"] } };
    await send({ kind: "view", instance: INSTANCE, version: 2, hostRendered: false, view: { nodes: [], page } });
    const doc = mount();
    receive(doc, { type: "cf:view:ready" });
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot" }); });
    const dialog = { type: "cf:view:dialog", version: 2, command: "pin",
      args: { spec: { kind: "confirm", title: "Pin this thread?", confirm: "Pin" }, initial: {} } };
    receive(doc, { ...dialog, id: 1 });
    expect(lastPost()?.data).toMatchObject({ id: 1, result: { ok: false } });
    receive(doc, { ...dialog, id: 2, version: 1 }, true);
    expect(lastPost()?.data).toMatchObject({ id: 2, result: { ok: false } });
    receive(doc, { ...dialog, id: 3 }, true);
    const prompt = await screen.findByTestId("plugin-window-dialog");
    expect(prompt.textContent).toContain("Pin this thread?");
    expect(prompt.dataset.theme).toMatch(/^github-(light|dark)$/);
    expect(prompt.style.getPropertyValue("--cf-surface")).toBeTruthy();
    const confirm = within(prompt).getByRole("button", { name: "Pin" });
    expect(confirm.hasAttribute("disabled")).toBe(true);
    await waitFor(() => { expect(confirm.hasAttribute("disabled")).toBe(false); });
    fireEvent.click(confirm);
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ id: 3, result: { ok: true } }); });
    const response = lastPost()?.data as { selection: string };
    const selection = response.selection;
    expect(selection).toMatch(/^[a-f0-9]{32}$/);
    const api = vi.mocked(callFrontend);
    api.mockReset().mockResolvedValue({ ok: true, asked: false, exitCode: 0, message: "done", data: null });
    const invoke = { type: "cf:view:invoke", version: 2, selection, command: "thread.pin", args: { pinned: true } };
    receive(doc, { ...invoke, id: 4 });
    receive(doc, { ...invoke, id: 5 });
    expect(api).toHaveBeenCalledTimes(1);
    await tick();
    receive(doc, { ...dialog, id: 6 }, true);
    await screen.findByTestId("plugin-window-dialog");
    receive(doc, { type: "cf:view:cancelInvoke", id: 6 });
    expect(screen.queryByTestId("plugin-window-dialog")).toBeNull();
  });

  it("exposes current UI 2 actions through Details without layout nodes", async () => {
    enable();
    await openDemo();
    const packet = (version: number, actions: string[]): SurfaceUpdateView => ({
      kind: "view", instance: INSTANCE, version, hostRendered: false,
      view: { nodes: [], page: { key: "runs", title: "Runs", html, packaged: true, actions,
        details: { summary: "One queued run", labels: { start: "Start run" } } } },
    });
    await send(packet(2, ["start"]));
    receive(mount(), { type: "cf:view:failed" });
    expect(screen.getByRole("button", { name: "Details" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("One queued run")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Start run" }));
    await tick();
    expect(surfaces.acts).toMatchObject([{ key: "start", instance: INSTANCE, version: 2 }]);
    await send(packet(3, []));
    expect(screen.queryByRole("button", { name: "Start run" })).toBeNull();
  });

  it("keeps an executable document on model changes and rebinds it on an asset-only save", async () => {
    enable();
    await openDemo();
    const bundle = { entry: "ui/index.html", assets: {}, events: [] };
    const packet = (version: number, files = bundle): SurfaceUpdateView => ({
      kind: "view", instance: INSTANCE, version, hostRendered: false,
      view: { ...demoView("overview"), page: { packaged: true, html, key: "runs", title: "Runs", model: version, actions: ["click"], bundle: files } },
    });
    await send(packet(2));
    const id = mount();
    receive(id, { type: "cf:view:ready" });
    await send(packet(3));
    expect(mount()).toBe(id);
    expect(lastPost()).toMatchObject({ id, data: { type: "cf:view:snapshot", version: 3, model: 3, actions: ["click"] } });
    await send(packet(3, { ...bundle, assets: { "ui/app.js": { mime: "text/javascript", data: "YQ==" } } }));
    const fresh = mount();
    expect(fresh).not.toBe(id);
    receive(id, { type: "cf:view:act", id: 1, key: "click", version: 3 }, true);
    expect(surfaces.acts).toHaveLength(0);
    receive(fresh, { type: "cf:view:ready" });
    expect(lastPost()).toMatchObject({ id: fresh, data: { type: "cf:view:snapshot", version: 3, model: 3 } });
  });

  it("waits for a replacement package after reconnecting at the same version", async () => {
    enable();
    await openDemo();
    const packet = (data: string): SurfaceUpdateView => {
      const assets = { "ui/app.js": { mime: "text/javascript", data } };
      const page = { key: "ui/index.html", title: "Page", html, bundle: { entry: "ui/index.html", assets, events: ["threads"] } };
      return { kind: "view", instance: INSTANCE, version: 2, hostRendered: false, view: { ...demoView("overview"), page } };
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

  it("keeps nodes on hosts without a dedicated view", async () => {
    await openDemo();
    await send(update(2));
    expect(screen.getByTestId("plugin-body")).toBeTruthy();
    expect(screen.queryByText("Compare")).toBeNull();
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
    const click = { type: "cf:view:act", id: 7, key: "click", version: 2 };
    receive(id, click, true);
    receive(id, { type: "cf:view:ready" });
    expect(lastPost()).toMatchObject({ type: "post", data: { type: "cf:view:snapshot", version: 2, actions: ["click"], model: { data: "</script>" } } });
    receive(id, click, false);
    receive(id, click, true, "https://example.org");
    receive(id, { ...click, key: "greet" }, true);
    receive(id, { ...click, version: 1 }, true);
    expect(surfaces.acts).toHaveLength(0);
    expect(invocationsOf("plugin.hello.greet")).toHaveLength(0);
    receive(id, { ...click, action: "forget", value: "bad", context: {} }, true);
    await tick();
    expect(surfaces.acts).toMatchObject([{ key: "click", instance: INSTANCE, version: 2, context: { activeThreadId: "s-3" } }]);
    expect(surfaces.acts[0]).not.toHaveProperty("action");
    expect(surfaces.acts[0]).not.toHaveProperty("value");
    expect(messages).toContainEqual({ type: "post", target: "*", id, data: { type: "cf:view:result", id: 7, ok: true } });
    await send(update(3));
    expect(mount()).toBe(id);
    expect(lastPost()?.data).toMatchObject({ version: 3 });
    receive(id, click, true);
    await send({ kind: "state", instance: INSTANCE, phase: "plugin-down", message: "", pluginState: "failed" });
    expect(screen.queryByTestId("plugin-document")).toBeNull();
    expect(screen.getByTestId("plugin-body")).toBeTruthy();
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
    receive(id, { type: "cf:view:act", key: "click", version: 2, id: 1 }, true);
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
      expect(screen.getByTestId("plugin-body")).toBeTruthy();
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
      expect(screen.getByTestId("plugin-body")).toBeTruthy();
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
    const page = { key: "custom", title: "Tracker", html, preferencesId: "bound", details: { summary: "", labels: {} }, bundle: { entry: "ui/index.html", assets: {}, events: [] } };
    await send({ kind: "view", instance: INSTANCE, version: 2, hostRendered: false, view: { nodes: [], page } });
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
    const page = { key: "custom", title: "Tracker", html, preferencesId: "bound", bundle: { entry: "ui/index.html", assets: {}, events: [] } };
    await send({ kind: "view", instance: INSTANCE, version: 2, hostRendered: false, view: { nodes: [], page } });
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
      bundle: { entry: "ui/index.html", assets: {}, events: [] } };
    await send({ kind: "view", instance: INSTANCE, version: 2, hostRendered: false, view: { nodes: [], page } });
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
    const get = vi.mocked(credentialFetch).mockReset().mockResolvedValue({ ok: true, data: { body: [], status: 200 } });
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
      bundle: { entry: "ui/index.html", assets: {}, events: [] } };
    await send({ kind: "view", instance: INSTANCE, version: 2, hostRendered: false, view: { nodes: [], page } });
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
    expect(backend).toHaveBeenCalledWith({ instance: INSTANCE, binding: "bound", version: 2, name: "set-count", inputJson: '{"count":0}' }, expect.any(AbortSignal));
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
    const watch = vi.mocked(watchFrontendResource);
    watch.mockImplementation(async function* (_request, signal) {
      yield { ok: true, data: { authenticated: false } };
      await new Promise<void>(resolve => { signal.addEventListener("abort", () => { resolve(); }); });
    });
    const page = { key: "global", title: "Board", html, preferencesId: "current",
      bundle: { entry: "ui/index.html", assets: {}, events: [], reads: ["pr.viewer"], commands: ["thread.archive"] } };
    await send({ kind: "view", instance: INSTANCE, version: 2, hostRendered: false, view: { nodes: [], page } });
    const doc = mount();
    receive(doc, { type: "cf:view:ready" });
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot" }); });
    const msg = { type: "cf:view:watchResource", id: 6, command: "pr.viewer", version: 2, args: {}, binding: "forged" };
    receive(doc, { ...msg, command: "thread.archive" }, true);
    receive(doc, { ...msg, version: 1 });
    expect(watch).not.toHaveBeenCalled();
    receive(doc, msg);
    receive(doc, msg);
    await tick();
    expect(watch).toHaveBeenCalledTimes(1);
    expect(watch.mock.calls[0]?.[0]).toEqual({ instance: INSTANCE, binding: "current", resource: "pr.viewer", version: 2, argsJson: "{}" });
    expect(lastPost()?.data).toEqual({ type: "cf:view:resource", id: 6, result: { ok: true, data: { authenticated: false } } });
    const read = vi.mocked(callFrontend);
    read.mockClear().mockImplementationOnce(() => new Promise(() => {}));
    receive(doc, { ...msg, type: "cf:view:read", id: 7 });
    receive(doc, { type: "cf:view:cancelRead", id: 7 });
    expect(read.mock.calls[0]?.[1].aborted).toBe(true);
    expect(watch.mock.calls[0]?.[1].aborted).toBe(false);
    receive(doc, { type: "cf:view:unwatchResource", id: 6 });
    expect(watch.mock.calls[0]?.[1].aborted).toBe(true);
    receive(doc, { ...msg, id: 8 });
    await tick();
    chooseTabItem(demoTab.id, "Plugin details");
    expect(watch.mock.calls[1]?.[1].aborted).toBe(true);
  });

  it("tells the page what kind of failure a read or a watch ended in, and an action only that it failed", async () => {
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
      bundle: { entry: "ui/index.html", assets: {}, events: [], reads: ["pr.branch"], commands: ["thread.pin"] } };
    await send(
      { kind: "state", instance: INSTANCE, phase: "live", message: "", pluginState: "running" },
      { kind: "view", instance: INSTANCE, version: 2, hostRendered: false, view: { nodes: [], page } },
    );
    const doc = mount();
    receive(doc, { type: "cf:view:ready" });
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot" }); });
    const changed = new ConnectError("failed precondition: head changed", Code.InvalidArgument, undefined, [{ desc: PageReadFailureSchema, value: { code: "changed" } }]);
    vi.mocked(callFrontend).mockReset().mockRejectedValue(changed);
    vi.mocked(watchFrontendResource).mockReset().mockImplementation(async function* () {
      yield { ok: false, error: "offline", code: "unavailable" };
      await Promise.resolve();
      throw changed;
    });
    const answers = () => messages.filter(m => m.id === doc && m.type === "post").map(m => m.data as { id?: number; result?: object });
    const call = async (type: "read" | "watchResource" | "invoke", id: number, name: string, select?: unknown) => {
      receive(doc, { type: `cf:view:${type}`, id, command: name, version: 2, args: {}, ...(select !== undefined && { select }) }, type === "invoke");
      await tick();
      return answers().filter(m => m.id === id).map(m => m.result);
    };
    expect(await call("read", 1, "pr.branch")).toEqual([{ ok: false, reason: "failed", error: "head changed", code: "changed" }]);
    expect(await call("watchResource", 2, "pr.branch")).toEqual([
      { ok: false, error: "offline", code: "unavailable" },
      { ok: false, error: "head changed", code: "changed" },
    ]);
    expect(await call("invoke", 3, "thread.pin")).toEqual([{ ok: false, reason: "failed", error: "head changed" }]);
    const select = ["headSha"];
    await call("read", 7, "pr.branch", select);
    await call("watchResource", 8, "pr.branch", select);
    await call("invoke", 9, "thread.pin", select);
    const fields = (calls: readonly unknown[][]) => calls.map(([request]) => (request as { select?: string[] }).select);
    expect(fields(vi.mocked(callFrontend).mock.calls)).toEqual([undefined, undefined, select, undefined]);
    expect(fields(vi.mocked(watchFrontendResource).mock.calls)).toEqual([undefined, select]);
    const unread = { ok: false, code: "invalid", error: "select is a list of paths to fields" };
    expect(await call("read", 10, "pr.branch", "headSha")).toEqual([unread]);
    expect(await call("watchResource", 11, "pr.branch", [1])).toEqual([unread]);
    const refused = { ok: false, error: "Command unavailable for this page or gesture" };
    expect(await call("read", 4, "pr.viewer")).toEqual([{ ...refused, code: "failed" }]);
    expect(await call("watchResource", 5, "pr.viewer")).toEqual([{ ...refused, code: "failed" }]);
    expect(await call("invoke", 6, "thread.archive")).toEqual([refused]);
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
    const watch = vi.mocked(watchFrontendResource);
    watch.mockClear().mockImplementation(async function* (_request, signal) {
      yield { ok: true, data: {} };
      await new Promise<void>(resolve => { signal.addEventListener("abort", () => { resolve(); }); });
    });
    const page = { key: "custom", title: "Review", html, preferencesId: "key",
      bundle: { entry: "ui/index.html", assets: {}, events: [], reads: ["pr.viewer"], commands: ["thread.pin"] } };
    await send(
      { kind: "state", instance: INSTANCE, phase: "live", message: "", pluginState: "running" },
      { kind: "view", instance: INSTANCE, version: 2, hostRendered: false, view: { nodes: [], page } },
    );
    const id = mount();
    receive(id, { type: "cf:view:ready" });
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot" }); });
    const msg = { type: "cf:view:watchResource", id: 6, command: "pr.viewer", version: 2, args: {} };
    receive(id, msg);
    await tick();
    vi.useFakeTimers();
    try {
      view.rerender(show(true));
      expect(screen.getByTestId("plugin-document").hasAttribute("data-native-page")).toBe(false);
      expect(messages.filter(m => m.type === "layout").at(-1)).toMatchObject({ id, w: 0, h: 0, blocked: true });
      const api = vi.mocked(callFrontend).mockClear();
      receive(id, { ...msg, type: "cf:view:invoke", command: "thread.pin", id: 7 }, true);
      vi.mocked(pageCredential).mockClear();
      receive(id, { ...msg, type: "cf:view:credential", command: "tracker", id: 9 }, true);
      expect(pageCredential).not.toHaveBeenCalled();
      receive(id, { ...msg, type: "cf:view:read", id: 8 });
      expect(api).not.toHaveBeenCalled();
      expect(watch.mock.calls[0]?.[1].aborted).toBe(false);
      act(() => { vi.advanceTimersByTime(pageCachePolicy.subscribeMs); });
      expect(watch.mock.calls[0]?.[1].aborted).toBe(true);
      view.rerender(show(false));
    } finally {
      vi.useRealTimers();
    }
    await tick();
    expect(mount()).toBe(id);
    expect(screen.getByTestId("plugin-document").dataset.nativePage).toBe("ready");
    expect(watch).toHaveBeenCalledTimes(2);
    expect(lastPost()?.data).toMatchObject({ type: "cf:view:resource", id: 6 });
    view.rerender(show(true));
    await send({ kind: "state", instance: INSTANCE, phase: "plugin-down", message: "", pluginState: "failed" });
    expect(screen.queryByTestId("plugin-document")).toBeNull();
    expect(watch.mock.calls[1]?.[1].aborted).toBe(true);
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
    let answer!: (result: Awaited<ReturnType<typeof callFrontend>>) => void;
    const api = vi.mocked(callFrontend).mockReset().mockImplementation(() => new Promise(resolve => { answer = resolve; }));
    vi.mocked(credentialFetch).mockClear();
    vi.mocked(pageCredential).mockClear();
    const page = { key: "custom", title: "Review", html, preferencesId: "key",
      bundle: { entry: "ui/index.html", assets: {}, events: [], reads: ["git.compare", "git.file"], commands: ["thread.pin"] } };
    await send(
      { kind: "state", instance: INSTANCE, phase: "live", message: "", pluginState: "running" },
      { kind: "view", instance: INSTANCE, version: 2, hostRendered: false, view: { nodes: [], page } },
    );
    const id = mount();
    receive(id, { type: "cf:view:ready" });
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot" }); });
    const since = messages.length;
    const told = () => messages.slice(since).filter(m => m.id === id && m.type === "post").map(m => m.data as { type: string; id?: number }).map(m => [m.type.slice("cf:view:".length), m.id]);
    const ask = (seq: number, type: string, command: string, args = {}) => { receive(id, { type: "cf:view:" + type, id: seq, command, version: 2, args }, type === "invoke"); };
    ask(1, "read", "git.compare");
    view.rerender(show(true));
    // What was on its way goes on.
    answer({ ok: true, exitCode: 0, asked: false, message: "", data: null });
    await tick();
    ask(2, "read", "git.file");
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
    ask(6, "read", "git.file");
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
    const api = vi.mocked(callFrontend).mockClear().mockResolvedValue({ ok: true, exitCode: 0, asked: false, message: "", data: {} });
    const watch = vi.mocked(watchFrontendResource).mockClear().mockImplementation(async function* (_request, signal) {
      yield { ok: true, data: {} };
      await new Promise<void>(resolve => { signal.addEventListener("abort", () => { resolve(); }); });
    });
    const page = { key: "custom", title: "Dashboard", html, preferencesId: "key",
      bundle: { entry: "ui/index.html", assets: {}, backgroundOwner: "hello", events: [], reads: ["pr.viewer"], commands: ["thread.pin"] } };
    await send(
      { kind: "state", instance: INSTANCE, phase: "live", message: "", pluginState: "running" },
      { kind: "view", instance: INSTANCE, version: 2, hostRendered: false, view: { nodes: [], page } },
    );
    const id = mount();
    receive(id, { type: "cf:view:ready" });
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot" }); });
    const msg = { type: "cf:view:watchResource", id: 10, command: "pr.viewer", version: 2, args: {} };
    receive(id, msg);
    await tick();
    vi.useFakeTimers();
    try {
      view.rerender(<Dashboard hidden />);
      act(() => { useUiStore.getState().select({ kind: "thread", id: "s-4" }); });
      act(() => { vi.advanceTimersByTime(pageCachePolicy.subscribeMs * 2); });
      expect(mount()).toBe(id);
      expect(watch.mock.calls[0]?.[1].aborted).toBe(false);
      receive(id, { ...msg, type: "cf:view:invoke", command: "thread.pin", id: 11 }, true);
      expect(api).not.toHaveBeenCalled();
      vi.mocked(pageCredential).mockReturnValue(new Promise(() => {}));
      receive(id, { ...msg, type: "cf:view:credentialStatus", command: "tracker", id: 14 });
      expect(pageCredential).toHaveBeenCalledOnce();
      receive(id, { ...msg, type: "cf:view:read", id: 12 });
      expect(api).toHaveBeenCalledOnce();
      view.rerender(<Dashboard hidden paused="hello" />);
      expect(watch.mock.calls[0]?.[1].aborted).toBe(true);
      expect(api.mock.calls[0]?.[1].aborted).toBe(true);
      expect(messages.slice(-2).map(m => m.data)).toEqual([{ type: "cf:view:held", id: 14 }, { type: "cf:view:held", id: 12 }]);
      receive(id, { ...msg, type: "cf:view:read", id: 13 });
      expect(api).toHaveBeenCalledOnce();
      expect(lastPost()?.data).toEqual({ type: "cf:view:held", id: 13 });
      view.rerender(<Dashboard hidden />);
      expect(watch).toHaveBeenCalledTimes(2);
      expect(messages.filter(m => m.type === "post").map(m => m.data)).toContainEqual({ type: "cf:view:resume" });
      view.unmount();
      expect(watch.mock.calls[1]?.[1].aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("tells a page how a navigation went that has covered it, and cancels its other actions", async () => {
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
    const api = vi.mocked(callFrontend).mockClear().mockReturnValue(answered);
    const page = { key: "custom", title: "Queue", html, preferencesId: "key",
      bundle: { entry: "ui/index.html", assets: {}, backgroundOwner: "hello", events: [], reads: [], commands: ["file.open", "thread.pin"] } };
    await send(
      { kind: "state", instance: INSTANCE, phase: "live", message: "", pluginState: "running" },
      { kind: "view", instance: INSTANCE, version: 2, hostRendered: false, view: { nodes: [], page } },
    );
    const id = mount();
    receive(id, { type: "cf:view:ready" });
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot" }); });
    receive(id, { type: "cf:view:invoke", id: 11, command: "file.open", version: 2, args: { path: "/a.go" } }, true);
    await tick();
    receive(id, { type: "cf:view:invoke", id: 12, command: "thread.pin", version: 2, args: { pinned: true } }, true);
    expect(api).toHaveBeenCalledTimes(2);
    view.rerender(at(true));
    expect(lastPost()?.data).toMatchObject({ type: "cf:view:response", id: 12, result: { ok: false, reason: "cancelled" } });
    expect(api.mock.calls.map(([, signal]) => signal.aborted)).toEqual([false, true]);
    answer(done);
    await waitFor(() => { expect(lastPost()?.data).toMatchObject({ type: "cf:view:response", id: 11, result: done }); });
  });

  it("allows background reads, requires a gesture for mutations and cancels on removal", async () => {
    enable();
    const demoTab = await openDemo();
    vi.mocked(pagePreferences).mockResolvedValue({ state: "", shared: "" });
    const api = vi.mocked(callFrontend);
    const result = { ok: true, asked: false, exitCode: 0, message: "found", data: { id: "s-3" } };
    api.mockResolvedValue(result);
    const page = {
      key: "ui/index.html", title: "Page", html, preferencesId: "key",
      bundle: { entry: "ui/index.html", assets: {}, events: [], reads: ["thread.get"], commands: ["thread.pin"] },
    };
    await send({ kind: "view", instance: INSTANCE, version: 2, hostRendered: false, view: { ...demoView("overview"), page } });
    const doc = mount();
    receive(doc, { type: "cf:view:ready" });
    await waitFor(() => {
      expect(lastPost()?.data).toMatchObject({ type: "cf:view:snapshot", reads: ["thread.get"], commands: ["thread.pin"] });
    });
    expect(lastPost()?.data).not.toHaveProperty("binding");
    const read = { type: "cf:view:read", id: 1, version: 2, command: "thread.get", args: {}, binding: "other" };
    receive(doc, read);
    await tick();
    expect(api).toHaveBeenCalledWith({ instance: INSTANCE, binding: "key", version: 2, command: "thread.get", argsJson: "{}", readOnly: true }, expect.any(AbortSignal));
    expect(lastPost()?.data).toEqual({ type: "cf:view:response", id: 1, result });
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
    expect(api).toHaveBeenLastCalledWith({ instance: INSTANCE, binding: "key", version: 2, readOnly: false, command: "thread.pin", argsJson: '{"pinned":true}' }, expect.any(AbortSignal));
    // The page's yes goes along with an action, never with a read.
    receive(doc, { ...pin, id: 3, yes: true }, true);
    receive(doc, { ...read, id: 4, yes: true });
    expect(api.mock.calls.slice(2).map(([req]) => req.yes)).toEqual([true, undefined]);
    const signal = api.mock.calls[1]?.[1];
    expect(signal?.aborted).toBe(false);
    chooseTabItem(demoTab.id, "Plugin details");
    expect(signal?.aborted).toBe(true);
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
    await openDemo();
    const bound = (version: number, preferencesId = "binding"): SurfaceUpdateView => ({
      kind: "view", instance: INSTANCE, version, hostRendered: false,
      view: { ...demoView("overview"), page: { key: "custom", title: "Compare", html, preferencesId } },
    });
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
    fireEvent.click(screen.getByRole("button", { name: "Standard" }));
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
    expect(lastPost()?.data).toMatchObject({ state: null, draft: null });
    expect(api).toHaveBeenCalledTimes(5);
  });

  it("shares values between pages of a surface, and tells the page what was kept of its write", async () => {
    const api = vi.mocked(pagePreferences);
    api.mockReset().mockResolvedValue({ state: "", shared: '{"wrap":true}' });
    enable();
    await openDemo();
    await send({
      kind: "view", instance: INSTANCE, version: 2, hostRendered: false,
      view: { nodes: [], page: { key: "ui/index.html", title: "Page", html, preferencesId: "binding", bundle: { entry: "ui/index.html", packageSession: "s", assets: {}, events: [] } } },
    });
    const doc = mount();
    receive(doc, { type: "cf:view:ready" });
    await tick();
    const shared = () => messages.filter((m) => m.id === doc && m.type === "post").map((m) => m.data as Record<string, unknown>).filter((m) => m.type === "cf:view:shared").at(-1);
    expect(shared()).toEqual({ type: "cf:view:shared", values: { wrap: true }, seq: 0 });
    receive(doc, { type: "cf:view:shared", patch: { wrap: false }, seq: 1 });
    expect(shared()).toEqual({ type: "cf:view:shared", values: { wrap: false }, seq: 1 });
    expect(api).toHaveBeenLastCalledWith(INSTANCE, "binding", { shared: '{"wrap":false}' });
    // Another page of the surface.
    act(() => { changeShared("hello/demo/thread:s-4", "other", { split: "side" }); });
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
    await send({
      kind: "view", instance: INSTANCE, version: 2, hostRendered: false,
      view: { ...demoView("overview"), page: { key: "custom", title: "Compare", html, preferencesId: "offline" } },
    });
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
    await openDemo();
    await send(update(2));
    const first = mount();
    receive(first, { type: "cf:view:ready" });
    receive(first, { type: "cf:view:remember", state: [7, 1] });
    receive(first, { type: "cf:view:remember", state: "x".repeat(8193) });
    fireEvent.click(screen.getByRole("button", { name: "Standard" }));
    expect(messages).toContainEqual({ type: "close", id: first });
    expect(screen.getByTestId("plugin-body")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Compare" }));
    receive(mount(), { type: "cf:view:failed" });
    expect(screen.getByText("Custom view failed").getAttribute("role")).toBe("status");
    fireEvent.click(screen.getByRole("button", { name: "Retry Compare" }));
    const next = mount();
    expect(next).not.toBe(first);
    receive(first, { type: "cf:view:failed" });
    receive(next, { type: "cf:view:ready" });
    expect(lastPost()).toMatchObject({ type: "post", id: next, data: { state: [7, 1] } });
    await send(update(3, "<p>Different document</p>"));
    expect(mount()).not.toBe(next);
    await send(update(4, html));
    expect(screen.getByTestId("plugin-document").dataset.nativePage).toBe("blocked");
    receive(mount(), { type: "cf:view:ready" });
    fireEvent.click(screen.getByRole("button", { name: "Standard" }));
    await send({ kind: "view", instance: INSTANCE, version: 5, view: demoView("overview"), hostRendered: false });
    await send(update(6));
    expect(screen.queryByTestId("plugin-document")).toBeNull();
    expect(screen.getByRole("button", { name: "Standard" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Compare" }));
    expect(screen.getByTestId("plugin-document").dataset.nativePage).toBe("blocked");
  });
});
