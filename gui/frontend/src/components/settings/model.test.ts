import { describe, expect, it } from "vitest";
import type { SettingFieldView, SettingPageView, SettingsSchemaView } from "@/api/settings";
import { sectionAdvanced } from "./advancedFields";
import { bucketKeybindings, explainedOptions, fieldRows, highlightParts, isBound, keybindingMessage, matchedOptions, matchField, pageSections, queryWords, searchGuiPages, searchSettings, settingsPages } from "./model";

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

function field(key: string, page: string, section: string, extra: Partial<SettingFieldView> = {}): SettingFieldView {
  return { ...base, key, title: key, type: "string", page, section, ...extra };
}

const pages: SettingPageView[] = [
  { id: "general", title: "General", description: "", sections: [{ id: "threads", title: "Threads", description: "" }, { id: "lifecycle", title: "Lifecycle", description: "" }] },
  { id: "source", title: "Source control", description: "", sections: [{ id: "github", title: "GitHub", description: "" }, { id: "projects", title: "Projects", description: "" }] },
  { id: "empty", title: "Empty", description: "", sections: [{ id: "nothing", title: "Nothing", description: "" }] },
];

const schema: SettingsSchemaView = {
  groups: [],
  pages,
  fields: [
    field("threads.default_model", "general", "threads", { title: "Model", row: "model" }),
    field("threads.default_effort", "general", "threads", { title: "Effort", row: "model" }),
    field("threads.auto_name", "general", "threads", { title: "Name threads automatically", description: "Names new threads from their first message." }),
    field("threads.cache_ttl_seconds", "general", "lifecycle", { title: "Prompt cache lifetime" }),
    // Out of section order in the list: search still follows the page's sections.
    field("projects.fetch_interval_seconds", "source", "projects", { title: "Fetch interval" }),
    field("github.poll_interval_seconds", "source", "github", { title: "Poll interval" }),
  ],
};

describe("search", () => {
  it("splits the query into lower-case words", () => {
    expect(queryWords("  Poll   INTERVAL ")).toEqual(["poll", "interval"]);
    expect(queryWords("   ")).toEqual([]);
  });

  it.each([
    ["title", ["automatically"], true],
    ["description", ["message"], true],
    ["key", ["auto_name"], true],
    ["every word must match", ["message", "zebra"], false],
    ["no words match everything", [], true],
  ])("matches a field by %s", (_name, words, want) => {
    const f = field("threads.auto_name", "general", "threads", { title: "Name threads automatically", description: "Names new threads from their first message." });
    expect(matchField(f, words)).toBe(want);
  });

  it("finds matches across pages in section order, with a count for every page", () => {
    const res = searchSettings(schema, ["interval"]);
    expect(res.hits.map((h) => [h.page.id, h.section?.title, h.field.key])).toEqual([
      ["source", "GitHub", "github.poll_interval_seconds"],
      ["source", "Projects", "projects.fetch_interval_seconds"],
    ]);
    expect(res.counts).toEqual({ general: 0, source: 2, empty: 0 });
  });

  it("marks every occurrence of every word, case-insensitively, merging overlaps", () => {
    expect(highlightParts("github.poll_interval_seconds", ["interval"])).toEqual([
      { text: "github.poll_", hit: false },
      { text: "interval", hit: true },
      { text: "_seconds", hit: false },
    ]);
    expect(highlightParts("Poll Poll", ["poll"])).toEqual([
      { text: "Poll", hit: true },
      { text: " ", hit: false },
      { text: "Poll", hit: true },
    ]);
    expect(highlightParts("abcd", ["abc", "bcd"])).toEqual([{ text: "abcd", hit: true }]);
    expect(highlightParts("plain", [])).toEqual([{ text: "plain", hit: false }]);
  });
});

describe("page layout", () => {
  it("lists a page's non-empty sections with their fields", () => {
    const general = pages[0];
    const empty = pages[2];
    if (!general || !empty) throw new Error("fixture");
    expect(pageSections(schema, general).map((s) => [s.section.id, s.fields.map((f) => f.key)])).toEqual([
      ["threads", ["threads.default_model", "threads.default_effort", "threads.auto_name"]],
      ["lifecycle", ["threads.cache_ttl_seconds"]],
    ]);
    expect(pageSections(schema, empty)).toEqual([]);
  });

  it("leaves out a field another field's editor owns, on its page and in search", () => {
    const appearance: SettingPageView = { id: "appearance", title: "Appearance", description: "", sections: [{ id: "window", title: "Window", description: "" }] };
    const s: SettingsSchemaView = {
      groups: [],
      pages: [appearance],
      fields: [
        field("appearance.backdrop", "appearance", "window", { title: "Backdrop" }),
        field("appearance.backdrop_file", "appearance", "window", { title: "Backdrop image" }),
      ],
    };
    expect(pageSections(s, appearance).map((x) => x.fields.map((f) => f.key))).toEqual([["appearance.backdrop"]]);
    expect(searchSettings(s, ["backdrop"]).hits.map((h) => h.field.key)).toEqual(["appearance.backdrop"]);
    expect(searchSettings(s, ["image"]).counts).toEqual({ appearance: 0 });
  });

  it("puts fields sharing a row id side by side, others alone", () => {
    const rows = fieldRows(schema.fields.filter((f) => f.section === "threads"));
    expect(rows.map((r) => r.map((f) => f.key))).toEqual([["threads.default_model", "threads.default_effort"], ["threads.auto_name"]]);
  });

  it("does not join two runs of the same row id split by another field", () => {
    const fs = [field("a", "p", "s", { row: "x" }), field("b", "p", "s"), field("c", "p", "s", { row: "x" })];
    expect(fieldRows(fs).map((r) => r.map((f) => f.key))).toEqual([["a"], ["b"], ["c"]]);
  });
});

describe("keybindings", () => {
  const sections = [
    { id: "thread", title: "Thread", description: "" },
    { id: "view", title: "View", description: "" },
    { id: "daemon", title: "Daemon", description: "" },
    { id: "git", title: "Git", description: "" },
  ];
  const kb = (cmd: string, section: string, defaultValue = "") => field(`keybindings.${cmd}`, "keybindings", section, { type: "keybinding", defaultValue });
  const fields = [
    kb("thread.new", "thread", "cmd+n"),
    kb("thread.rename", "thread"),
    kb("thread.archive", "thread"),
    kb("view.settings", "view", "cmd+,"),
    kb("daemon.restart", "daemon"),
    kb("git.fetch", "git", "cmd+alt+f"),
  ];

  it("knows a bound value", () => {
    expect([isBound("cmd+n"), isBound(""), isBound("none"), isBound(undefined)]).toEqual([true, false, false, false]);
  });

  it("with Bound only: bound commands shown, the rest behind the expander, empty categories folded", () => {
    // thread.rename bound by an override, git.fetch unbound on purpose.
    const values = { "keybindings.thread.rename": "cmd+shift+r", "keybindings.git.fetch": "none" };
    const b = bucketKeybindings(sections, fields, values, true);
    expect(b.categories.map((c) => [c.section.id, c.shown.map((f) => f.key), c.unbound.map((f) => f.key)])).toEqual([
      ["thread", ["keybindings.thread.new", "keybindings.thread.rename"], ["keybindings.thread.archive"]],
      ["view", ["keybindings.view.settings"], []],
    ]);
    expect(b.empty.map((e) => [e.section.id, e.fields.length])).toEqual([
      ["daemon", 1],
      ["git", 1],
    ]);
    expect([b.bound, b.total]).toEqual([3, 6]);
  });

  it("without Bound only: every category with every command, nothing folded", () => {
    const b = bucketKeybindings(sections, fields, {}, false);
    expect(b.categories.map((c) => [c.section.id, c.shown.length, c.unbound.length])).toEqual([
      ["thread", 3, 0],
      ["view", 1, 0],
      ["daemon", 1, 0],
      ["git", 1, 0],
    ]);
    expect(b.empty).toEqual([]);
    expect([b.bound, b.total]).toEqual([3, 6]);
  });
});

describe("settingsPages", () => {
  const page = (id: string): SettingPageView => ({ id, title: id, description: "", sections: [] });
  const gui = ["plugins", "skills", "memory"].map(page);
  it.each([
    ["the GUI's own after Plugins, Advanced last", ["general", "keybindings", "plugins", "ember", "advanced"], ["general", "keybindings", "plugins", "skills", "memory", "ember", "advanced"]],
    ["without a Plugins schema page, at the end", ["general", "advanced"], ["general", "advanced", "plugins", "skills", "memory"]],
    ["no schema pages", [], ["plugins", "skills", "memory"]],
  ])("%s", (_, schema, want) => {
    expect(settingsPages(schema.map(page), gui).map((p) => p.id)).toEqual(want);
  });
  it("keeps the schema's page where the GUI also has one", () => {
    const schemaPlugins = { ...page("plugins"), title: "Schema" };
    expect(settingsPages([schemaPlugins, page("advanced")], gui).find((p) => p.id === "plugins")).toBe(schemaPlugins);
  });
});

describe("searchGuiPages", () => {
  const skills: SettingPageView = {
    id: "skills",
    title: "Skills",
    description: "",
    sections: [
      { id: "installed", title: "Installed", description: "On this Mac." },
      { id: "browse", title: "Browse", description: "Search the marketplace." },
      { id: "registries", title: "Registries", description: "The marketplaces Claude Code has." },
    ],
  };
  // Also a schema page: its fields are what the search finds.
  const plugins: SettingPageView = { id: "plugins", title: "Plugins", description: "", sections: [{ id: "browse", title: "Browse", description: "" }] };

  it.each([
    ["the page's title finds every section", ["skills"], ["installed", "browse", "registries"]],
    ["a section's title", ["browse"], ["browse"]],
    ["a description, every word", ["skills", "marketplace"], ["browse", "registries"]],
    ["nothing", ["fonts"], []],
  ])("%s", (_name, words, want) => {
    const r = searchGuiPages([skills, plugins], new Set(["plugins"]), words);
    expect(r.hits.map((h) => h.section.id)).toEqual(want);
    expect(r.counts).toEqual({ skills: want.length });
  });

  it("finds nothing without words", () => {
    expect(searchGuiPages([skills], new Set(), [])).toEqual({ hits: [], counts: {} });
  });

  it("finds a section by its keywords", () => {
    const memory: SettingPageView = {
      id: "memory",
      title: "Memory",
      description: "",
      sections: [{ id: "remembered", title: "Remembered", description: "Every thread reads these.", keywords: ["forget", "preferences", "standing"] }],
    };
    for (const w of ["forget", "preferences", "standing"]) {
      expect(searchGuiPages([memory], new Set(), [w]).hits.map((h) => h.section.id)).toEqual(["remembered"]);
    }
    expect(searchGuiPages([memory, skills], new Set(), ["forget"]).counts).toEqual({ memory: 1, skills: 0 });
  });

  it("finds a field behind a section's Advanced disclosure", () => {
    const key = "dictation.spoken_symbols";
    const field = { key, title: "Spoken symbols", description: "“underscore”", page: "dictation", section: "dictation", enumDescriptions: [] as string[] } as SettingFieldView;
    const s: SettingsSchemaView = { groups: [], fields: [field], pages: [{ id: "dictation", title: "Dictation", description: "", sections: [{ id: "dictation", title: "", description: "" }] }] };
    expect(sectionAdvanced["dictation/dictation"]?.has(key)).toBe(true);
    expect(searchSettings(s, ["underscore"]).hits.map((h) => h.field.key)).toEqual([key]);
  });
});

describe("explained enum options", () => {
  const naming = field("projects.branch_naming", "source", "projects", {
    title: "Branch names",
    type: "enum",
    description: "How a new worktree's branch is named.",
    enumValues: ["semantic", "prefix", "custom"],
    enumLabels: ["Semantic", "Prefix", "Custom instructions"],
    enumDescriptions: ["A type like feat.", "Your own word first.", "You tell the model."],
    enumExamples: ["feat/add-filter", "cf/add-filter", ""],
  });
  const plain = field("appearance.theme", "general", "threads", { type: "enum", enumValues: ["dark"], enumLabels: ["GitHub Dark"] });

  it("reads them parallel to the values; a field without sentences has none", () => {
    expect(explainedOptions(naming)[1]).toEqual({ value: "prefix", label: "Prefix", description: "Your own word first.", example: "cf/add-filter" });
    expect(explainedOptions(plain)).toEqual([]);
  });

  it.each([
    ["an option's name", ["semantic"], true],
    ["an option's sentence", ["own", "word"], true],
    ["no option's example: the shown one follows the prefix", ["feat/add"], false],
    ["the field's title and an option", ["branch", "custom"], true],
    ["a word nowhere", ["semantic", "zzz"], false],
  ])("finds the field by %s", (_name, words, want) => {
    expect(matchField(naming, words)).toBe(want);
  });

  it("does not search the labels of options that explain nothing", () => {
    expect(matchField(plain, ["github"])).toBe(false);
  });

  it.each([
    ["the option the word names", ["prefix"], ["prefix"]],
    ["several words of one option", ["custom", "instruction"], ["custom"]],
    ["only words the field's own text lacks", ["branch", "semantic"], ["semantic"]],
    ["none when its own text has every word", ["branch", "named"], []],
  ])("marks %s", (_name, words, want) => {
    expect(matchedOptions(naming, words).map((o) => o.value)).toEqual(want);
  });

  it("gives a hit the field it depends on", () => {
    const prefix = field("projects.branch_prefix", "source", "projects", { dependsOn: naming.key, dependsOnValue: "prefix" });
    const s: SettingsSchemaView = { groups: [], pages, fields: [naming, prefix] };
    expect(searchSettings(s, ["projects.branch_prefix"]).hits[0]?.parent).toBe(naming);
    expect(searchSettings(s, ["projects.branch_naming"]).hits[0]?.parent).toBeUndefined();
  });
});

describe("keybindingMessage", () => {
  const titles: Record<string, string> = { "tab.close": "Close Tab", "pane.close": "Close Pane" };
  const titleOf = (id: string) => titles[id];
  it.each([
    ["one owner", "cmd+w is already bound to tab.close", "⌘W is already bound to Close Tab"],
    ["two owners", "cmd+shift+w is already bound to tab.close, pane.close", "⇧⌘W is already bound to Close Tab, Close Pane"],
    ["an id with no title stays", "cmd+j is already bound to nope.nope", "⌘J is already bound to nope.nope"],
    ["reserved", "cmd+k is reserved by the app", "⌘K is reserved by the app"],
    ["anything else as it is", "not a chord: cmd+", "not a chord: cmd+"],
  ])("%s", (_n, message, want) => {
    expect(keybindingMessage(message, titleOf)).toBe(want);
  });
});
