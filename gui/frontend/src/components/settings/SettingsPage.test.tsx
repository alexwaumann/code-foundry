import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SettingFieldView, SettingPageView, SettingsSchemaView } from "@/api/settings";
import { listSetting } from "@/lib/settingList";

// The settings sheet over a small schema shaped like the daemon's: the page logic (nav,
// sections, pairs, dependents, keybinding buckets, search, Escape) is the GUI's; the real
// schema's pages and fields are internal/store/settings's (tested in Go).
const notify = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notify", () => ({ notify, notifyProgress: vi.fn(), dismissNotice: vi.fn() }));
const save = vi.hoisted(() => ({ fn: vi.fn<(v: Record<string, string>) => Promise<{ ok: true }>>() }));
const runCommand = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));
vi.mock("@/stores/commands", async (orig) => ({ ...(await orig<typeof import("@/stores/commands")>()), runCommand }));
const schemaRef = vi.hoisted(() => ({ current: null as SettingsSchemaView | null }));
vi.mock("@/api/settings", async (orig) => ({ ...(await orig<typeof import("@/api/settings")>()), getSettingsSchema: () => Promise.resolve(schemaRef.current) }));
vi.mock("@/api/memory", async (orig) => ({
  ...(await orig<typeof import("@/api/memory")>()),
  getMemory: () => Promise.resolve({ entries: [], injected: 0, injectedBytes: 0, maxEntries: 40, maxBytes: 4096, maxEntryChars: 500, dir: "/m", error: "", version: 1 }),
}));
vi.mock("@/stores/settings", async (orig) => ({ ...(await orig<typeof import("@/stores/settings")>()), saveSettings: save.fn }));

const { SettingsSheet } = await import("./SettingsSheet");
// Ember adds its page's flame, its reset and its editors when it loads, as the app does.
await import("@/ember");
const { TooltipProvider } = await import("@/components/ui/tooltip");
const { AppDialogOutlet } = await import("@/components/dialog/AppDialogOutlet");
const { useSettingsStore } = await import("@/stores/settings");
const { useSettingsPrefsStore } = await import("@/stores/settingsPrefs");
const { useViewsStore } = await import("@/stores/views");

const base: Omit<SettingFieldView, "key" | "title" | "type" | "page" | "section"> = {
  description: "",
  group: "g",
  enumValues: [],
  enumLabels: [],
  enumDescriptions: [],
  enumExamples: [],
  defaultValue: "",
  restartRequired: false,
  min: 0,
  max: 0,
  placeholder: "",
  unit: "",
  dependsOn: "",
  dependsOnValue: "",
  row: "",
};
const f = (key: string, title: string, type: SettingFieldView["type"], page: string, section: string, extra: Partial<SettingFieldView> = {}): SettingFieldView => ({ ...base, key, title, type, page, section, ...extra });
const sec = (id: string, title: string) => ({ id, title, description: "" });
const pages: SettingPageView[] = [
  { id: "general", title: "General", description: "", sections: [sec("threads", "Threads"), sec("textgen", "Text generation"), sec("lifecycle", "Lifecycle")] },
  { id: "appearance", title: "Appearance", description: "", sections: [sec("terminal", "Terminal"), sec("window", "Window")] },
  { id: "notifications", title: "Notifications", description: "", sections: [sec("alerts", "Alerts")] },
  // A page whose single section is untitled, with a row the GUI adds (sectionRowSearch).
  { id: "dictation", title: "Dictation", description: "", sections: [sec("dictation", "")] },
  { id: "source", title: "Source control", description: "", sections: [sec("github", "GitHub"), sec("projects", "Projects")] },
  { id: "keybindings", title: "Keybindings", description: "", sections: [sec("thread", "Thread"), sec("terminal", "Terminal"), sec("project", "Project")] },
  { id: "plugins", title: "Plugins", description: "", sections: [sec("registries", "Registries")] },
  { id: "advanced", title: "Advanced", description: "", sections: [sec("logging", "Logging")] },
];
const models = { enumValues: ["claude-opus-5-5[1m]", "claude-sonnet-5-5[1m]"], enumLabels: ["Opus 5.5", "Sonnet 5.5"] };
const fields: SettingFieldView[] = [
  f("threads.default_model", "Model", "enum", "general", "threads", { ...models, defaultValue: "claude-sonnet-5-5[1m]", row: "model", description: "The default for new threads." }),
  f("threads.default_effort", "Effort", "enum", "general", "threads", { enumValues: ["low", "medium", "high"], defaultValue: "medium", row: "model", description: "The default effort for new threads." }),
  f("threads.default_worktree", "New threads work in", "enum", "general", "threads", { enumValues: ["worktree", "current"], enumLabels: ["A fresh copy of the project", "The project folder itself"], defaultValue: "current" }),
  // Auto-tidy's two rows, as the daemon's schema has them.
  f("threads.auto_save_after", "Save idle threads for later", "enum", "general", "threads", {
    description: "A thread with no activity for this long (no message to or from Claude) moves to Snoozed with no alarm. Pinned threads, and threads that are working or waiting on you, stay.",
    enumValues: ["off", "1d", "3d", "1w", "2w", "1mo"],
    enumLabels: ["Off", "After 1 day", "After 3 days", "After 1 week", "After 2 weeks", "After 1 month"],
    defaultValue: "off",
  }),
  f("threads.auto_archive_after", "Archive saved threads", "enum", "general", "threads", {
    description: "A thread that has sat in Snoozed with no alarm or event for this long is archived. Its work is kept.",
    enumValues: ["off", "1w", "2w", "1mo", "3mo"],
    enumLabels: ["Off", "After 1 week", "After 2 weeks", "After 1 month", "After 3 months"],
    defaultValue: "off",
  }),
  f("threads.auto_name", "Name threads automatically", "bool", "general", "threads", { defaultValue: "true" }),
  f("models.utility", "Utility model", "enum", "general", "textgen", { ...models, defaultValue: "claude-sonnet-5-5[1m]" }),
  // A field in another section that depends on a toggle (no real one does today).
  f("threads.name_style", "Name style", "enum", "general", "textgen", { enumValues: ["short", "long"], defaultValue: "short", dependsOn: "threads.auto_name" }),
  f("threads.cache_ttl_seconds", "Prompt cache lifetime", "int", "general", "lifecycle", { defaultValue: "3600", unit: "s", min: 60, max: 86400 }),
  f("appearance.font_family", "Terminal font", "list", "appearance", "terminal", { defaultValue: listSetting(["Menlo"]) }),
  f("appearance.font_size", "Terminal font size", "int", "appearance", "terminal", { defaultValue: "13", unit: "pt", min: 9, max: 28 }),
  f("appearance.scrollback_lines", "Scrollback", "int", "appearance", "terminal", { defaultValue: "30000", min: 100, max: 100000, restartRequired: true }),
  f("appearance.backdrop", "Backdrop", "enum", "appearance", "window", { enumValues: ["forest", "none", "custom"], defaultValue: "forest" }),
  f("appearance.backdrop_file", "Backdrop file", "string", "appearance", "window"),
  f("notifications.sound", "Alert sound", "bool", "notifications", "alerts", { defaultValue: "false" }),
  f("notifications.sound_volume", "Volume", "int", "notifications", "alerts", { defaultValue: "50", min: 0, max: 100, dependsOn: "notifications.sound" }),
  f("github.poll_interval_seconds", "Poll interval", "int", "source", "github", { defaultValue: "60", min: 30, max: 3600 }),
  f("projects.fetch_interval_seconds", "Fetch interval", "int", "source", "projects", { defaultValue: "300", min: 60, max: 3600 }),
  f("projects.branch_naming", "Branch names", "enum", "source", "projects", {
    description: "How a new worktree's branch is named.",
    enumValues: ["semantic", "prefix", "custom"],
    enumLabels: ["Semantic", "Prefix", "Custom instructions"],
    enumDescriptions: ["A type, then a slug.", "Your word, then a slug.", "You tell the model."],
    enumExamples: ["feat/add-filter", "cf/add-filter", ""],
    defaultValue: "semantic",
  }),
  f("projects.branch_prefix", "Branch prefix", "string", "source", "projects", { description: "Before the slash.", defaultValue: "cf", dependsOn: "projects.branch_naming", dependsOnValue: "prefix" }),
  f("projects.branch_instructions", "Branch instructions", "string", "source", "projects", { description: "Your custom instructions.", dependsOn: "projects.branch_naming", dependsOnValue: "custom" }),
  f("logging.level", "Log level", "enum", "advanced", "logging", { enumValues: ["info", "debug"], defaultValue: "info" }),
  f("keybindings.thread.new", "New Thread", "keybinding", "keybindings", "thread", { defaultValue: "cmd+n", description: "Start a thread." }),
  f("keybindings.thread.archive", "Archive Thread", "keybinding", "keybindings", "thread"),
  f("keybindings.thread.fork", "Fork Thread", "keybinding", "keybindings", "thread"),
  f("keybindings.terminal.new", "New Terminal", "keybinding", "keybindings", "terminal", { defaultValue: "cmd+t" }),
  f("keybindings.project.add", "Add Project", "keybinding", "keybindings", "project"),
  f("keybindings.project.remove", "Remove Project", "keybinding", "keybindings", "project"),
];
const schema: SettingsSchemaView = { groups: [], pages, fields };

function setValues(values: Record<string, string>, extra: { loadError?: string; restartPending?: string[] } = {}): void {
  useSettingsStore.setState((s) => ({
    snapshot: { values, path: "/Users/me/.code-foundry/settings.toml", revision: (s.snapshot?.revision ?? 0) + 1, loadError: extra.loadError ?? "", issues: [], restartPending: extra.restartPending ?? [] },
  }));
}

function open(page = "general") {
  useViewsStore.setState({ settingsOpen: true, settingsPage: page, themesOpen: false, usageOpen: false, helpOpen: false });
  // The app's outlet, as in App.tsx: a page opens some of its dialogs with openDialog.
  return render(
    <TooltipProvider>
      <SettingsSheet />
      <AppDialogOutlet />
    </TooltipProvider>,
  );
}

const row = (key: string) => {
  const el = document.querySelector<HTMLElement>(`[data-setting="${CSS.escape(key)}"]`);
  if (!el) throw new Error(`no row ${key}`);
  return el;
};
const has = (key: string) => document.querySelector(`[data-setting="${CSS.escape(key)}"]`) !== null;
const trigger = (key: string) => {
  const el = row(key).querySelector<HTMLElement>('[data-slot="select-trigger"]');
  if (!el) throw new Error(`no select ${key}`);
  return el;
};
const options = (key: string) => {
  fireEvent.keyDown(trigger(key), { key: "Enter" });
  const out = screen.getAllByRole("option").map((o) => o.textContent);
  fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
  return out;
};
const nav = (id: string) => screen.getByTestId(`settings-nav-${id}`);
const body = () => screen.getByTestId("settings-body");
const search = () => screen.getByRole<HTMLInputElement>("searchbox", { name: "Search settings" });
const spin = (key: string) => within(row(key)).getByRole<HTMLInputElement>("spinbutton");
const press = (el: Element, key: string) => {
  fireEvent.keyDown(el, { key });
};

beforeAll(() => {
  // Radix Select scrolls the selected item into view; jsdom has no layout.
  Element.prototype.scrollIntoView = () => undefined;
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.releasePointerCapture = () => undefined;
  Element.prototype.scrollTo = () => undefined;
});
beforeEach(() => {
  vi.clearAllMocks();
  schemaRef.current = schema;
  save.fn.mockImplementation((v) => {
    act(() => {
      setValues({ ...useSettingsStore.getState().snapshot?.values, ...v });
    });
    return Promise.resolve({ ok: true as const });
  });
  useSettingsStore.setState({ schema, schemaError: null, snapshot: null });
  setValues({});
  useSettingsPrefsStore.setState({ boundOnly: true });
});
afterEach(cleanup);

describe("the settings page", () => {
  it("lists the schema's pages with the app's own after Plugins, Advanced last; General first, one page's sections at a time", async () => {
    open();
    const navEl = screen.getByRole("navigation", { name: "Settings pages" });
    expect(within(navEl).getAllByRole("button").map((b) => b.textContent)).toEqual(["General", "Appearance", "Notifications", "Dictation", "Source control", "Keybindings", "Plugins", "Skills", "Memory", "Advanced"]);
    expect(nav("general").getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("heading", { name: "General", level: 2 })).toBeTruthy();
    expect(within(body()).getAllByTestId("settings-section").map((s) => s.querySelector("h3")?.textContent)).toEqual(["Threads", "Text generation", "Lifecycle"]);
    expect(has("appearance.font_size")).toBe(false);
    // The raw key is not shown under a row (only in search results).
    expect(within(row("threads.auto_name")).queryByTestId("setting-key")).toBeNull();
    expect(row("threads.auto_name").textContent).not.toContain("threads.auto_name");
    expect(screen.getByTestId("settings-path").textContent).toBe("~/.code-foundry/settings.toml");
    // The search has the keyboard on open.
    await waitFor(() => {
      expect(document.activeElement).toBe(search());
    });

    fireEvent.click(nav("appearance"));
    expect(nav("appearance").getAttribute("aria-current")).toBe("page");
    expect(nav("general").getAttribute("aria-current")).toBeNull();
    expect(body().dataset.page).toBe("appearance");
    expect(screen.getByRole("heading", { name: "Appearance", level: 2 })).toBeTruthy();
    expect(has("threads.auto_name")).toBe(false);
    // A field another field's editor owns (the backdrop's file) has no row of its own.
    expect(has("appearance.backdrop")).toBe(true);
    expect(has("appearance.backdrop_file")).toBe(false);

    // The app's own pages: Memory's description.
    fireEvent.click(nav("memory"));
    expect(screen.getByTestId("settings-page-description").textContent).toBe("What threads have been told to remember about this app and how they work in it.");
  });

  it("an enum's trigger names the value alone; its list marks the setting's default", () => {
    open();
    expect(trigger("threads.default_model").dataset.value).toBe("claude-sonnet-5-5[1m]");
    // The trigger hides the list's " (default)" with CSS: e2e (settings.spec.ts).
    expect(trigger("threads.default_effort").dataset.value).toBe("medium");
    expect(options("threads.default_model")).toEqual(["Opus 5.5", "Sonnet 5.5 (default)"]);
    expect(row("threads.default_worktree").textContent).toContain("New threads work in");
    expect(trigger("threads.default_worktree").dataset.value).toBe("current");
    expect(options("threads.default_worktree")).toEqual(["A fresh copy of the project", "The project folder itself (default)"]);
    // Escape in the open list closes the list, not the page.
    expect(screen.getByTestId("settings-page")).toBeTruthy();
  });

  it("a number shows its unit inside the box; restart-required fields say so, live ones do not", () => {
    open();
    expect(within(row("threads.cache_ttl_seconds")).getByTestId("setting-unit").textContent).toBe("s");
    expect(spin("threads.cache_ttl_seconds").value).toBe("3600");
    expect(within(row("models.utility")).queryByTestId("restart-hint")).toBeNull();
    fireEvent.click(nav("appearance"));
    expect(spin("appearance.font_size").value).toBe("13");
    expect(within(row("appearance.font_size")).getByTestId("setting-unit").textContent).toBe("pt");
    expect(within(row("appearance.font_size")).queryByTestId("restart-hint")).toBeNull();
    const terminal = document.querySelector('[data-section="terminal"]');
    expect(terminal?.querySelector('[data-setting="appearance.scrollback_lines"] [data-testid="restart-hint"]')).not.toBeNull();
  });

  it("a list is typed with commas between its items; cleared, the setting is reset", () => {
    setValues({ "appearance.font_family": listSetting(["Iosevka", "Menlo"]) });
    open("appearance");
    const field = () => within(row("appearance.font_family")).getByRole<HTMLInputElement>("textbox");
    const enter = (text: string) => {
      fireEvent.change(field(), { target: { value: text } });
      fireEvent.blur(field());
    };
    expect(field().value).toBe("Iosevka, Menlo");
    enter("Iosevka, Menlo");
    expect(save.fn).not.toHaveBeenCalled();
    enter("SF Mono ,, Menlo");
    expect(save.fn).toHaveBeenLastCalledWith({ "appearance.font_family": listSetting(["SF Mono", "Menlo"]) });
    enter("");
    expect(save.fn).toHaveBeenLastCalledWith({ "appearance.font_family": "" });
  });

  it("a dependent row dims while its toggle is off (its editor still works); across sections it says why", () => {
    open();
    const naming = () => row("threads.name_style");
    expect(naming().dataset.dimmed).toBeUndefined();
    fireEvent.click(within(row("threads.auto_name")).getByRole("switch"));
    expect(save.fn).toHaveBeenCalledWith({ "threads.auto_name": "false" });
    expect(naming().dataset.dimmed).toBe("true");
    expect(naming().textContent).toContain("Not used while Name threads automatically is off.");
    expect((trigger("threads.name_style") as HTMLButtonElement).disabled).toBe(false);
    expect(row("models.utility").dataset.dimmed).toBeUndefined();

    // Right under its toggle: dimmed, no sentence; on again, not dimmed.
    fireEvent.click(nav("notifications"));
    expect(row("notifications.sound_volume").dataset.dimmed).toBe("true");
    expect(row("notifications.sound_volume").textContent).not.toContain("Not used while");
    fireEvent.click(within(row("notifications.sound")).getByRole("switch"));
    expect(row("notifications.sound_volume").dataset.dimmed).toBeUndefined();
  });

  it.each([
    ["semantic", false, false],
    ["prefix", true, false],
    ["custom", false, true],
  ])("Branch names %s shows only its own setting, right under it", (mode, prefix, instructions) => {
    setValues({ "projects.branch_naming": mode, "projects.branch_prefix": "cf", "projects.branch_instructions": "" });
    open("source");
    expect(has("projects.branch_prefix")).toBe(prefix);
    expect(has("projects.branch_instructions")).toBe(instructions);
    const shown = prefix ? "projects.branch_prefix" : instructions ? "projects.branch_instructions" : null;
    if (shown) {
      expect(row("projects.branch_naming").nextElementSibling).toBe(row(shown));
      expect(row(shown).className).toContain("pl-10");
      expect(row(shown).dataset.dimmed).toBeUndefined();
    }
  });

  it("a bool saves and its switch says so (no toast); a number out of range is refused inline; the restart badge shows once changed", async () => {
    open();
    const sw = within(row("threads.auto_name")).getByRole("switch");
    expect(sw.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(sw);
    await waitFor(() => {
      expect(sw.getAttribute("aria-checked")).toBe("false");
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(notify).not.toHaveBeenCalledWith(expect.objectContaining({ level: "success" }));

    fireEvent.click(nav("appearance"));
    spin("appearance.font_size").focus();
    fireEvent.change(spin("appearance.font_size"), { target: { value: "99" } });
    press(spin("appearance.font_size"), "Enter");
    expect(within(row("appearance.font_size")).getByTestId("setting-error").textContent).toBe("Enter a number from 9 to 28.");
    expect(save.fn.mock.calls.some(([v]) => "appearance.font_size" in v)).toBe(false);

    spin("appearance.scrollback_lines").focus();
    fireEvent.change(spin("appearance.scrollback_lines"), { target: { value: "20000" } });
    press(spin("appearance.scrollback_lines"), "Enter");
    expect(save.fn).toHaveBeenLastCalledWith({ "appearance.scrollback_lines": "20000" });
    act(() => {
      setValues({ ...useSettingsStore.getState().snapshot?.values }, { restartPending: ["appearance.scrollback_lines"] });
    });
    expect(within(row("appearance.scrollback_lines")).getByTestId("restart-pending")).toBeTruthy();
  });

  it("a switch, a list and a recorder keep the focus while their save runs, and take no second change until it ends", async () => {
    let end: (() => void) | undefined;
    save.fn.mockImplementation(() => new Promise((resolve) => { end = () => { resolve({ ok: true }); }; }));
    const settled = async () => { await act(async () => { end?.(); await Promise.resolve(); }); };
    open();
    const sw = within(row("threads.auto_name")).getByRole("switch");
    sw.focus();
    fireEvent.click(sw);
    fireEvent.click(sw);
    expect(save.fn).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(sw);
    expect(sw).toHaveProperty("disabled", false);
    await settled();
    fireEvent.click(sw);
    expect(save.fn).toHaveBeenCalledTimes(2);
    await settled();

    const list = trigger("threads.default_effort");
    list.focus();
    press(list, "Enter");
    press(screen.getByRole("option", { name: "high" }), "Enter");
    // Radix hands the focus back in a timeout, while the save still runs.
    await waitFor(() => { expect(document.activeElement).toBe(list); });
    expect(save.fn).toHaveBeenLastCalledWith({ "threads.default_effort": "high" });
    expect(list).toHaveProperty("disabled", false);
    await settled();

    fireEvent.click(nav("keybindings"));
    const recorder = within(row("keybindings.thread.new")).getByRole("button", { name: /shortcut/ });
    fireEvent.click(recorder);
    press(recorder, "F6");
    expect(save.fn).toHaveBeenLastCalledWith({ "keybindings.thread.new": "f6" });
    fireEvent.click(recorder);
    expect(recorder.getAttribute("data-recording")).toBeNull();
    expect(document.activeElement).toBe(recorder);
    await settled();
  });

  it("a number reverts on Escape, which leaves the page open, and commits on Enter", () => {
    open("appearance");
    const size = spin("appearance.font_size");
    size.focus();
    fireEvent.change(size, { target: { value: "15" } });
    press(size, "Escape");
    expect(size.value).toBe("13");
    expect(useViewsStore.getState().settingsOpen).toBe(true);
    expect(save.fn).not.toHaveBeenCalled();
    size.focus();
    fireEvent.change(size, { target: { value: "15" } });
    press(size, "Enter");
    expect(save.fn).toHaveBeenCalledExactlyOnceWith({ "appearance.font_size": "15" });
  });

  it("hand edits to the file show on the open page; a file that does not parse says so until fixed", () => {
    open("appearance");
    act(() => {
      setValues({ "appearance.font_size": "18" });
    });
    expect(spin("appearance.font_size").value).toBe("18");
    act(() => {
      setValues({ "appearance.font_size": "18" }, { loadError: "toml: line 2: expected ']'" });
    });
    expect(screen.getByTestId("settings-load-error").textContent).toContain("expected ']'");
    act(() => {
      setValues({});
    });
    expect(screen.queryByTestId("settings-load-error")).toBeNull();
    expect(spin("appearance.font_size").value).toBe("13");
  });

  it("Open settings file in Finder runs file.open-in on it", () => {
    open();
    fireEvent.click(screen.getByTestId("reveal-settings"));
    expect(runCommand).toHaveBeenCalledWith("file.open-in", { settings: "true", app: "com.apple.finder" });
  });

  it("Escape outside a field closes the page", () => {
    open();
    press(screen.getByRole("heading", { name: "Settings", exact: true } as never), "Escape");
    expect(useViewsStore.getState().settingsOpen).toBe(false);
  });
});

describe("Keybindings", () => {
  it("Bound only folds unbound commands behind a count; categories with none share one card; off shows every command", () => {
    open("keybindings");
    const bound = screen.getByTestId("settings-bound-only");
    expect(bound.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("settings-page-description").textContent).toContain("2 of 6 commands have a shortcut.");
    expect(within(body()).getAllByTestId("settings-section").flatMap((s) => [...s.querySelectorAll("[data-setting]")])).toHaveLength(2);
    expect(within(row("keybindings.thread.new")).getByRole("button", { name: /shortcut/ }).textContent).toBe("⌘N");

    // Thread: its bound commands, then "N more unbound", which opens the rest in place.
    const thread = () => {
      const el = document.querySelector<HTMLElement>('[data-testid="settings-section"][data-section="thread"]');
      if (!el) throw new Error("no thread section");
      return el;
    };
    expect(thread().querySelector('[data-setting="keybindings.thread.archive"]')).toBeNull();
    const more = screen.getByTestId("keybindings-more-thread");
    expect(more.textContent).toBe("2 more unbound");
    fireEvent.click(more);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(within(row("keybindings.thread.archive")).getByRole("button", { name: /shortcut/ }).textContent).toBe("Add shortcut");

    // Project has nothing bound: it is in the shared card, collapsed.
    const empty = screen.getByTestId("keybindings-unbound-card");
    expect(screen.getByRole("heading", { name: "No shortcuts yet" })).toBeTruthy();
    const project = screen.getByTestId("keybindings-category-project");
    expect(project.textContent).toContain("Project");
    expect(project.textContent).toContain("2 unbound");
    expect(empty.querySelectorAll("[data-setting]")).toHaveLength(0);
    fireEvent.click(project);
    expect(empty.querySelectorAll("[data-setting]")).toHaveLength(2);

    // Off: every command, every category its own card; the choice is the persisted pref.
    fireEvent.click(bound);
    expect(bound.getAttribute("aria-checked")).toBe("false");
    expect(useSettingsPrefsStore.getState().boundOnly).toBe(false);
    expect(document.querySelectorAll("[data-setting]")).toHaveLength(6);
    expect(screen.queryByTestId("keybindings-unbound-card")).toBeNull();
  });

  it("Bound only survives a reload (localStorage)", async () => {
    localStorage.clear();
    open("keybindings");
    fireEvent.click(screen.getByTestId("settings-bound-only"));
    expect(JSON.parse(localStorage.getItem("code-foundry.settingsPrefs") ?? "{}")).toMatchObject({ state: { boundOnly: false } });
    useSettingsPrefsStore.setState({ boundOnly: true }, false);
    localStorage.setItem("code-foundry.settingsPrefs", JSON.stringify({ state: { boundOnly: false }, version: 1 }));
    await act(async () => {
      await useSettingsPrefsStore.persist.rehydrate();
    });
    expect(screen.getByTestId("settings-bound-only").getAttribute("aria-checked")).toBe("false");
    localStorage.clear();
  });

  it("the recorder refuses a reserved chord inline, shows the daemon's refusal, saves a valid one; Escape cancels a recording, then closes", async () => {
    open("keybindings");
    const recorder = () => within(row("keybindings.thread.new")).getByRole("button", { name: /shortcut/ });
    const error = () => within(row("keybindings.thread.new")).queryByTestId("setting-error")?.textContent;
    fireEvent.click(recorder());
    expect(recorder().dataset.recording).toBe("true");
    fireEvent.keyDown(recorder(), { key: "k", code: "KeyK", metaKey: true });
    expect(error()).toBe("⌘K is reserved by the app");
    expect(save.fn).not.toHaveBeenCalled();

    // A collision is the daemon's refusal (internal/store/settings): shown under the row.
    save.fn.mockImplementationOnce(() => Promise.resolve({ ok: false, error: "invalid settings", issues: { "keybindings.thread.new": "cmd+t is already bound to terminal.new" } } as never));
    fireEvent.click(recorder());
    fireEvent.keyDown(recorder(), { key: "t", code: "KeyT", metaKey: true });
    await waitFor(() => {
      expect(error()).toBe("⌘T is already bound to New Terminal");
    });

    fireEvent.click(recorder());
    fireEvent.keyDown(recorder(), { key: "Y", code: "KeyY", metaKey: true, shiftKey: true });
    await waitFor(() => {
      expect(recorder().textContent).toBe("⇧⌘Y");
    });
    expect(save.fn).toHaveBeenLastCalledWith({ "keybindings.thread.new": "cmd+shift+y" });

    // Escape while recording is the recorder's cancel; on the idle recorder it closes the sheet.
    fireEvent.click(recorder());
    fireEvent.keyDown(recorder(), { key: "Escape", code: "Escape" });
    expect(recorder().dataset.recording).toBeUndefined();
    expect(useViewsStore.getState().settingsOpen).toBe(true);
    fireEvent.keyDown(recorder(), { key: "Escape", code: "Escape" });
    expect(useViewsStore.getState().settingsOpen).toBe(false);
  });

  it("a collision in the file reads with the chord's glyphs and both commands' titles", () => {
    useSettingsStore.setState((s) => ({
      snapshot: s.snapshot && { ...s.snapshot, issues: [{ key: "keybindings.thread.new", message: "cmd+t is already bound to terminal.new, project.nope" }] },
    }));
    open("keybindings");
    expect(within(row("keybindings.thread.new")).getByTestId("setting-error").textContent).toBe("In the file: ⌘T is already bound to New Terminal, project.nope");
  });
});

describe("search", () => {
  it.each([
    ["prefix", ["projects.branch_naming", "projects.branch_prefix"], "Branch prefix"],
    ["custom instruction", ["projects.branch_naming", "projects.branch_instructions"], "Branch instructions"],
    ["semantic", ["projects.branch_naming"], null],
  ])("“%s” finds the option and the setting its mode hides, dimmed and still editable", (query, want, dimmed) => {
    setValues({ "projects.branch_naming": "semantic", "projects.branch_prefix": "cf", "projects.branch_instructions": "" });
    open("source");
    fireEvent.change(search(), { target: { value: query } });
    const hits = [...screen.getByTestId("settings-results").querySelectorAll<HTMLElement>("[data-setting]")];
    expect(hits.map((h) => h.dataset.setting)).toEqual(want);
    expect(hits[0]?.dataset.dimmed).toBeUndefined();
    if (dimmed) {
      expect(hits[1]?.dataset.dimmed).toBe("true");
      expect(hits[1]?.textContent).toContain("Not used while Branch names is Semantic.");
      expect(within(hits[1] as HTMLElement).getByRole<HTMLInputElement>("textbox", { name: dimmed }).disabled).toBe(false);
    }
  });

  it("a hidden setting of the mode in use is an ordinary hit", () => {
    setValues({ "projects.branch_naming": "prefix", "projects.branch_prefix": "cf", "projects.branch_instructions": "" });
    open("source");
    fireEvent.change(search(), { target: { value: "branch prefix" } });
    expect(row("projects.branch_prefix").dataset.dimmed).toBeUndefined();
    expect(row("projects.branch_prefix").textContent).not.toContain("Not used while");
  });

  it("lists matches from every page under page and section, keys marked, the nav counting per page", () => {
    open();
    fireEvent.change(search(), { target: { value: "interval" } });
    const results = screen.getByTestId("settings-results");
    expect(screen.getByTestId("settings-result-count").textContent).toBe("2 results for “interval” across all settings");
    expect(results.querySelectorAll("[data-setting]")).toHaveLength(2);
    expect(within(results).getAllByTestId("setting-crumb").map((c) => c.textContent)).toEqual(["Source control › GitHub", "Source control › Projects"]);
    const key = within(row("github.poll_interval_seconds")).getByTestId("setting-key");
    expect(key.textContent).toBe("github.poll_interval_seconds");
    expect([...key.querySelectorAll("mark")].map((m) => m.textContent)).toEqual(["interval"]);
    expect(within(nav("source")).getByTestId("settings-nav-count").textContent).toBe("2");
    expect(within(nav("general")).getByTestId("settings-nav-count").textContent).toBe("0");
    expect(document.querySelectorAll('[aria-current="page"]')).toHaveLength(0);
    // A result saves like its row on its page.
    spin("github.poll_interval_seconds").focus();
    fireEvent.change(spin("github.poll_interval_seconds"), { target: { value: "120" } });
    press(spin("github.poll_interval_seconds"), "Enter");
    expect(save.fn).toHaveBeenCalledWith({ "github.poll_interval_seconds": "120" });

    fireEvent.change(search(), { target: { value: "font" } });
    expect(has("appearance.font_size")).toBe(true);
    expect(has("appearance.font_family")).toBe(true);
    expect(has("threads.auto_name")).toBe(false);
    fireEvent.change(search(), { target: { value: "new terminal" } });
    expect(within(row("keybindings.terminal.new")).getByTestId("setting-crumb").textContent).toBe("Keybindings › Terminal");
    fireEvent.change(search(), { target: { value: "zzzz" } });
    expect(screen.getByTestId("settings-results").textContent).toContain("No settings match “zzzz”.");
  });

  it("Escape clears the search and goes back to the page; Escape on the empty search closes", () => {
    open();
    fireEvent.change(search(), { target: { value: "interval" } });
    press(search(), "Escape");
    expect(search().value).toBe("");
    expect(screen.getByRole("heading", { name: "General", level: 2 })).toBeTruthy();
    expect(useViewsStore.getState().settingsOpen).toBe(true);
    press(search(), "Escape");
    expect(useViewsStore.getState().settingsOpen).toBe(false);
  });

  it("a nav item while searching clears the search and shows that page", () => {
    open();
    fireEvent.change(search(), { target: { value: "interval" } });
    fireEvent.click(nav("advanced"));
    expect(search().value).toBe("");
    expect(body().dataset.page).toBe("advanced");
  });

  it("“skills registries” finds Skills › Registries, counted on the nav, which opens the page", () => {
    open();
    fireEvent.change(search(), { target: { value: "skills registries" } });
    expect(screen.getAllByTestId("settings-section-hit").map((h) => h.textContent)).toEqual(["Skills › RegistriesThe marketplaces Claude Code knows about, and refreshing them."]);
    expect(within(nav("skills")).getByTestId("settings-nav-count").textContent).toBe("1");
    fireEvent.click(screen.getByTestId("settings-section-hit"));
    expect(body().dataset.page).toBe("skills");
    expect(screen.getByTestId("skill-registries")).toBeTruthy();
  });

  it.each(["remembered", "forget", "preferences", "standing"])("“%s” finds Memory › Remembered, which opens the page", (word) => {
    open();
    fireEvent.change(search(), { target: { value: word } });
    const hits = screen.getAllByTestId("settings-section-hit").filter((h) => h.textContent.includes("Memory › Remembered"));
    expect(hits).toHaveLength(1);
    if (word === "remembered") expect(screen.getAllByTestId("settings-section-hit").map((h) => h.textContent)).toEqual(["Memory › RememberedEvery thread in every project reads these before its first action."]);
    fireEvent.click(hits[0] as HTMLElement);
    expect(body().dataset.page).toBe("memory");
  });
});

// The pages whose settings follow a switch: Ember's dim under Enable Ember, quietly; Dictation's
// leave the page while it is off; the search finds both, dimmed, saying why.
describe("settings that follow a switch", () => {
  const emberPage: SettingPageView = { id: "ember", title: "Ember", description: "", sections: [sec("experiment", "Experiment"), sec("models", "Models"), sec("sessions", "Fresh sessions")] };
  const effort = { enumValues: ["low", "medium", "high"], defaultValue: "high" };
  const on = { dependsOn: "ember.enabled" };
  const dictationOn = { dependsOn: "dictation.enabled" };
  const switched: SettingsSchemaView = {
    groups: [],
    pages: [...pages.filter((p) => p.id !== "advanced"), emberPage, ...pages.filter((p) => p.id === "advanced")],
    fields: [
      ...fields,
      f("dictation.enabled", "Dictation", "bool", "dictation", "dictation", { defaultValue: "false" }),
      f("dictation.anywhere", "Dictate anywhere", "bool", "dictation", "dictation", { defaultValue: "false", ...dictationOn }),
      f("dictation.spoken_symbols", "Spoken symbols", "bool", "dictation", "dictation", { defaultValue: "false", ...dictationOn }),
      f("ember.enabled", "Enable Ember", "bool", "ember", "experiment", { defaultValue: "false" }),
      f("ember.model", "Model", "enum", "ember", "models", { ...models, defaultValue: "claude-opus-5-5[1m]", row: "ember-model", description: "The model Ember runs on.", ...on }),
      f("ember.effort", "Effort", "enum", "ember", "models", { ...effort, row: "ember-model", ...on }),
      f("ember.worker_effort", "Worker effort", "enum", "ember", "models", { ...effort, description: "Effort for Ember's worker threads.", ...on }),
      f("ember.epoch_max_hours", "Session age limit", "int", "ember", "sessions", { defaultValue: "24", unit: "h", min: 1, max: 720, ...on }),
    ],
  };
  const emberRows = ["ember.model", "ember.effort", "ember.worker_effort", "ember.epoch_max_hours"];
  beforeEach(() => {
    schemaRef.current = switched;
    useSettingsStore.setState({ schema: switched });
  });

  it("finds Reset Ember at the end of the page and keeps it available while Ember is off", () => {
    open();
    expect(screen.queryByTestId("ember-reset-review")).toBeNull();
    fireEvent.change(search(), { target: { value: "reset ember" } });
    expect(within(nav("ember")).getByTestId("settings-nav-count").textContent).toBe("1");
    fireEvent.click(screen.getByTestId("settings-section-hit"));
    expect(body().dataset.page).toBe("ember");
    const reset = screen.getByRole("region", { name: "Reset Ember" });
    expect(within(body()).getAllByTestId("settings-section").at(-1)).toBe(reset);
    expect(reset.textContent).toContain("This can’t be undone.");
    expect(within(reset).getByRole<HTMLButtonElement>("button", { name: "Review reset…" }).disabled).toBe(false);
    expect(within(row("ember.enabled")).getByRole("switch").getAttribute("aria-checked")).toBe("false");
    expect(save.fn).not.toHaveBeenCalled();
  });

  it("Escape during reset review returns to the Ember settings sheet", async () => {
    const api = (await import("@/ember/testing")).emberResetApi;
    const read = vi.spyOn(api, "reviewEmberReset").mockResolvedValueOnce({
      token: "review", threadId: "", enabled: false, blockers: [],
      memories: 0, requests: 0, tasks: 0, followUps: 0, questions: 0, timers: 0, proposals: 0, messages: 0, earlierChats: 0,
    });
    try {
      open("ember");
      const button = screen.getByTestId("ember-reset-review");
      fireEvent.click(button);
      const field = await screen.findByRole("textbox", { name: /Type RESET to confirm/ });
      expect(document.activeElement).toBe(field);
      // The question opens with its field, in one render; Radix hands Escape from the sheet to its
      // layer in the effects after it (DismissableLayer's update), which a user's key never beats.
      await act(async () => { await Promise.resolve(); });
      press(field, "Escape");
      await waitFor(() => { expect(document.activeElement).toBe(button); });
      expect(screen.queryByTestId("ember-reset-dialog")).toBeNull();
      expect(body().dataset.page).toBe("ember");
    } finally {
      read.mockRestore();
    }
  });

  it("Ember off dims its settings, the model pair too, with no note on the page; on, none dim", () => {
    open("ember");
    for (const key of emberRows) expect(row(key).dataset.dimmed).toBe("true");
    expect(row("ember.enabled").dataset.dimmed).toBeUndefined();
    expect(body().textContent).not.toContain("Not used while");
    // Not indented: the pair and the rows keep their place in their own sections.
    expect(row("ember.worker_effort").className).not.toContain("pl-10");
    // Still editable while dimmed.
    expect((trigger("ember.model") as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(within(row("ember.enabled")).getByRole("switch"));
    for (const key of emberRows) expect(row(key).dataset.dimmed).toBeUndefined();
  });

  it.each([
    ["session age", "ember.epoch_max_hours", "Not used while Enable Ember is off."],
    ["worker effort", "ember.worker_effort", "Not used while Enable Ember is off."],
    ["spoken symbols", "dictation.spoken_symbols", "Not used while Dictation is off."],
    ["anywhere", "dictation.anywhere", "Not used while Dictation is off."],
  ])("“%s” finds %s while its switch is off, dimmed and saying why", (query, key, note) => {
    open();
    fireEvent.change(search(), { target: { value: query } });
    const hit = within(screen.getByTestId("settings-results")).getByText((_, el) => el?.getAttribute("data-setting") === key);
    expect(hit.dataset.dimmed).toBe("true");
    expect(hit.textContent).toContain(note);
  });

  it("with its switch on, a hit is an ordinary row", () => {
    setValues({ "dictation.enabled": "true", "ember.enabled": "true" });
    open();
    for (const [query, key] of [
      ["spoken symbols", "dictation.spoken_symbols"],
      ["session age", "ember.epoch_max_hours"],
    ] as const) {
      fireEvent.change(search(), { target: { value: query } });
      expect(row(key).dataset.dimmed).toBeUndefined();
      expect(row(key).textContent).not.toContain("Not used while");
    }
  });
});
