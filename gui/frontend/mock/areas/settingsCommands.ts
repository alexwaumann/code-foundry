/**
 * settings.get, settings.set and settings.reset, as
 * internal/command/commands_settings.go runs them over the mock's settings store, and the
 * window's backdrop.import and backdrop.remove (commands_backdrop.go).
 */
import { SettingType, type SettingField } from "../../src/gen/codefoundry/v1/settings_pb";
import { verb, type CommandEntry } from "../command";
import { CommandError } from "../errors";
import type { InvokeOut } from "../gitops";
import { RENAMED } from "../gen";
import { callerIsUser, goQuote } from "../invoke";
import { DENY_LABEL, shown as shownToUser, type MockAsk } from "../requests";
import type { SettingsSnapshotInit } from "../settings";
import { parseTyped, publicSetting, typed } from "../settingValue";
import { conformPreview, parseMode } from "../layout";
import { refuseViewChoice } from "../viewChoice";
import { type World } from "../world";
import type { UiContext } from "../../src/gen/codefoundry/v1/command_pb";
import { othersAsked } from "../othersAsked";

type Field = Pick<SettingField, "key" | "title" | "description" | "type" | "defaultValue" | "userOnly" | "page" | "restartRequired" | "asks" | "placeholder">;

/** settingsWarnings: the file does not parse, or it holds values the app ignores (only key's, when given). */
export function settingsWarnings(snap: SettingsSnapshotInit, key: string): string[] {
  const out: string[] = [];
  const path = snap.path ?? "";
  if (snap.loadError) out.push(`${path} does not parse (${snap.loadError}); the last settings that loaded are in effect (the defaults if none have); fix the file by hand`);
  const keys: string[] = [];
  for (const is of snap.issues ?? []) {
    if (key === "") {
      if (keys[keys.length - 1] !== is.key) keys.push(is.key ?? "");
    } else if (is.key === key) out.push(`${key} in ${path} is ignored: ${is.message ?? ""}`);
  }
  if (keys.length > 0) {
    const noun = keys.length === 1 ? "value is" : "values are";
    out.push(`${String(keys.length)} ${noun} ignored in ${path} (kept in the file until fixed; see the "# Ignored:" lines): ${keys.join(", ")}`);
  }
  return out;
}

/** settingChange: a user-only setting refuses all but the user. */
function settingChange(world: World, ctx: UiContext | undefined, f: Field): void {
  if (f.userOnly && !callerIsUser(ctx)) {
    let place = "Settings";
    const page = world.settings.pages().find((p) => p.id === f.page);
    if (page) place += ` → ${page.title}`;
    if (f.title) place += ` → ${f.title}`;
    throw new CommandError("unavailable", `${f.key} can only be changed by hand, in ${place}; a command from a thread (its terminal too), a page or a plugin cannot change it`, true);
  }
}

/** The field of key, or the daemon's refusal of a key it does not know. */
function field(world: World, key: string): Field {
  const f = world.settings.fields().find((x) => x.key === world.settings.keyOf(key));
  const renamed = key.startsWith("keybindings.") ? RENAMED[key.slice("keybindings.".length)] : undefined;
  if (!f && renamed) throw new CommandError("invalid", renamed);
  if (!f) throw new CommandError("invalid", `unknown setting ${goQuote(key)} (run \`code-foundry settings get\` to list them)`);
  return f as Field;
}

function restartNote(f: Field): string {
  return f.restartRequired ? " (applies after a daemon restart)" : "";
}

/** f's value in snap, as JSON. */
const shown = (f: Field, snap: SettingsSnapshotInit): string => JSON.stringify(publicSetting(f.type, snap.values?.[f.key] ?? ""));

async function out(message: string, json: Promise<unknown>, warnings: string[]): Promise<InvokeOut> {
  return { message, resultJson: JSON.stringify(await json), ...(warnings.length ? { warnings } : {}) };
}

/** The settings as settings.get has them now: settings.set's and settings.reset's --json. */
function settingJson(world: World, keys: string[]): Promise<unknown> {
  return world.operationResult("settings.get", { keys });
}

/** settingPair: one key and its value of a settings.set call. A repeatable arg travels joined by newlines, so with one key its value is whole. */
function settingPairs(a: Record<string, string>): { key: string; value: string }[] {
  const keys = (a.key ?? "").split("\n");
  if (keys.length === 1) return [{ key: (keys[0] ?? "").trim(), value: a.value ?? "" }];
  const values = (a.value ?? "").split("\n");
  if (values.length !== keys.length) {
    throw new CommandError("invalid", `argument "value": ${String(keys.length)} keys and ${String(values.length)} values: give one value for each key, and a value with a line break alone`);
  }
  return keys.map((k, i) => ({ key: k.trim(), value: values[i] ?? "" }));
}

const counted = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${String(n)} ${many}`);

/** threadsOpenAsQuestion (commands_settings_set.go): what settings.set asks before a switch of layout.threads_open_as, and its button. */
function threadsOpenAsQuestion(world: World, a: Record<string, string>): { message: string; label: string } {
  let pairs;
  try {
    pairs = settingPairs(a);
  } catch {
    return { message: "", label: "" };
  }
  const value = pairs.findLast((p) => p.key === "layout.threads_open_as")?.value.trim() ?? "";
  let mode;
  try {
    mode = parseMode(value);
  } catch {
    return { message: "", label: "" };
  }
  if (value === "" || mode === "tabs") return { message: "", label: "" };
  const vp = world.layout.viewport;
  let p;
  try {
    p = conformPreview(world.layout.state(), mode, vp.width, vp.height);
  } catch {
    return { message: "", label: "" };
  }
  const tabs = p.thread_tabs + p.composers;
  if (tabs + p.panes + p.moved === 0) return { message: "", label: "" };
  const moved = p.moved === 1 ? " 1 other tab moves to a pane of its own." : p.moved > 1 ? ` ${String(p.moved)} other tabs move to a pane of their own.` : "";
  const nothingLost = "\n\nNothing is lost: those threads stay in the sidebar and keep running, and each one's diff, files and terminals come back when you open it.";
  if (mode === "panes") {
    const closing = tabs > 0 ? ` ${counted(tabs, "other thread tab", "other thread tabs")} in ${counted(p.spaces, "space", "spaces")} will close.` : "";
    return { message: `Each pane keeps the thread it is showing now.${closing}${moved}${tabs > 0 ? nothingLost : ""}`, label: "Switch to Panes" };
  }
  let closing = "";
  if (p.panes > 0) closing = ` ${counted(p.panes, "other thread pane", "other thread panes")}${tabs > p.panes ? ` (${counted(tabs, "thread tab", "thread tabs")})` : ""} will close.`;
  else if (tabs > 0) closing = ` ${counted(tabs, "other thread tab", "other thread tabs")} will close.`;
  return { message: `Each space keeps the thread pane you used last.${closing}${moved}${tabs + p.panes > 0 ? nothingLost : ""}`, label: "Switch to Single" };
}

/** asks_settings.go lowerFirst: a title in a sentence. */
const lowerFirst = (s: string) => s.slice(0, 1).toLowerCase() + s.slice(1);

/** asks_settings.go settingsNote: what follows from changing what asks, each named when there are several, and when it applies. */
function settingsNote(asking: Field[], named: boolean): string {
  const out = asking.map((f) => (named ? `${f.title}: ${f.asks}` : f.asks));
  const later = asking.filter((f) => f.restartRequired).map((f) => f.key);
  if (later.length > 0) {
    if (!named) out.push("It applies after a daemon restart.");
    else if (later.length === 1) out.push(`${later[0] ?? ""} applies after a daemon restart.`);
    else out.push(`${later.join(" and ")} apply after a daemon restart.`);
  }
  return out.join(" ");
}

/**
 * setSettingsAsk (asks_settings.go): what a sandboxed thread's or a page's settings.set asks when it
 * changes a setting that names a program or where plugins come from; the call is held whole.
 */
function setSettingsAsk(world: World, ctx: UiContext | undefined, a: Record<string, string>): MockAsk | null {
  const now = world.settings.values();
  const all: { f: Field; value: string }[] = [];
  for (const p of settingPairs(a)) {
    const f = field(world, p.key);
    settingChange(world, ctx, f);
    const value = parseTyped(f.key, f.type, p.value);
    shownToUser("value", value);
    all.push({ f, value });
  }
  const asking = all.filter((c) => c.f.asks && (now[c.f.key] ?? "") !== c.value).map((c) => c.f);
  if (asking.length === 0) return null;
  const keys = all.map((c) => c.f.key);
  const call = { command: "settings.set", args: { key: keys.join("\n"), value: a.value ?? "" } };
  const note = settingsNote(asking, all.length > 1);
  const one = all.length === 1 ? all[0] : undefined;
  if (one) {
    return { title: `Change the ${lowerFirst(one.f.title)}?`, summary: `Set ${one.f.key}`, command: "", text: typed(one.f.type, one.value), note, allow: "Change setting", deny: DENY_LABEL, inThread: false, call };
  }
  return {
    title: "Change these settings?", summary: `Set ${keys[0] ?? ""} and ${String(all.length - 1)} more`, command: "", text: all.map((c) => `${c.f.key} = ${typed(c.f.type, c.value)}`).join("\n"),
    note, allow: "Change settings", deny: DENY_LABEL, inThread: false, call,
  };
}

/** resetSettingAsk (asks_settings.go): settings.reset's question, for a setting that asks and is not at its default. */
function resetSettingAsk(world: World, ctx: UiContext | undefined, a: Record<string, string>): MockAsk | null {
  const f = field(world, a.key ?? "");
  settingChange(world, ctx, f);
  if (!f.asks || (world.settings.values()[f.key] ?? "") === f.defaultValue) return null;
  let def = typed(f.type, f.defaultValue);
  if (def === "" && f.type !== SettingType.LIST) def = f.placeholder;
  return {
    title: `Reset the ${lowerFirst(f.title)}?`, summary: `Reset ${f.key}`, command: "",
    note: `It goes back to its default${def ? `, ${def}` : ""}. ${settingsNote([f], false)}`,
    allow: "Reset setting", deny: DENY_LABEL, inThread: false, call: { command: "settings.reset", args: { key: f.key } },
  };
}

export function settingsCommands(world: World): CommandEntry[] {
  return [
    verb("settings.get", {
      run: async (_ctx, a) => {
        const keys = (a.keys ?? "")
          .split("\n")
          .filter((k) => k.trim() !== "")
          .map((k) => field(world, k).key);
        const one = keys.length === 1 ? (keys[0] ?? "") : "";
        const warnings = settingsWarnings(world.settings.snapshot(), one);
        const vals = (await world.operationResult("settings.get", keys.length ? { keys } : {})) as { items: { key: string; value?: unknown; hidden?: boolean }[] };
        const only = one ? vals.items[0] : undefined;
        if (only) return out(only.hidden ? "" : typed(field(world, one).type, world.settings.values()[one] ?? ""), Promise.resolve(vals), warnings);
        const message = vals.items
          .toSorted((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0))
          .map((v) => `${v.key} = ${v.hidden ? "(hidden)" : JSON.stringify(v.value)}`)
          .join("\n");
        return out(message, Promise.resolve(vals), warnings);
      },
    }),
    verb("settings.set", {
      confirmIf: othersAsked((_ctx, a) => threadsOpenAsQuestion(world, a).message !== ""),
      confirm: (_ctx, a) => threadsOpenAsQuestion(world, a).message,
      confirmLabel: (_ctx, a) => threadsOpenAsQuestion(world, a).label,
      asks: (ctx, a) => setSettingsAsk(world, ctx, a),
      run: (ctx, a) => {
        // Every key and value is checked before any is written.
        const values: Record<string, string> = {};
        const fields: Field[] = [];
        for (const p of settingPairs(a)) {
          const f = field(world, p.key);
          settingChange(world, ctx, f);
          if (f.key in values) throw new CommandError("invalid", `argument "key": ${f.key} is given twice`);
          values[f.key] = parseTyped(f.key, f.type, p.value);
          refuseViewChoice(world, f.key, values[f.key]);
          fields.push(f);
        }
        const snap = world.settings.update(values);
        const keys = fields.map((f) => f.key);
        return out(fields.map((f) => `${f.key} = ${shown(f, snap)}${restartNote(f)}`).join("\n"), settingJson(world, keys), settingsWarnings(snap, ""));
      },
    }),
    verb("settings.reset", {
      asks: (ctx, a) => resetSettingAsk(world, ctx, a),
      run: (ctx, a) => {
        const f = field(world, a.key ?? "");
        const { key } = f;
        settingChange(world, ctx, f);
        const snap = world.settings.update({ [key]: "" });
        return out(`${key} = ${shown(f, snap)} (default)${restartNote(f)}`, settingJson(world, [key]), settingsWarnings(snap, ""));
      },
    }),
    verb("backdrop.import", {
      run: (_ctx, a) => {
        const b = world.backdrops.import(a.path ?? "");
        return Promise.resolve({ message: `added backdrop ${b.name}`, resultJson: JSON.stringify(b) });
      },
    }),
    verb("backdrop.remove", {
      run: (_ctx, a) => {
        world.backdrops.remove(a.name ?? "");
        return Promise.resolve({ message: `removed backdrop ${a.name ?? ""}`, resultJson: "" });
      },
    }),
  ];
}
