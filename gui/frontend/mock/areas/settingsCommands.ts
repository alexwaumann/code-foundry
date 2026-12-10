/**
 * settings.get, settings.set, settings.reset, settings.path and settings.reveal, as
 * internal/command/commands_settings.go runs them over the mock's settings store.
 */
import { SettingType, type SettingField } from "../../src/gen/codefoundry/v1/settings_pb";
import { verb, type CommandEntry } from "../command";
import { CommandError } from "../errors";
import type { InvokeOut } from "../gitops";
import { goJSON } from "../goJson";
import { callerIsUser, callerUntrusted, confirmedIn, goQuote } from "../invoke";
import type { SettingsSnapshotInit } from "../settings";
import { ConfirmNeeded, type World } from "../world";
import type { UiContext } from "../../src/gen/codefoundry/v1/command_pb";

type Field = Pick<SettingField, "key" | "title" | "description" | "type" | "defaultValue" | "userOnly" | "page" | "restartRequired">;

/** SettingValue: settings.get's (and set's and reset's) JSON for one setting. */
export function settingValue(f: Field, v: string): Record<string, unknown> {
  return {
    key: f.key,
    value: v,
    default: f.defaultValue,
    title: f.title ?? "",
    description: f.description ?? "",
    type: (SettingType[f.type] ?? "unspecified").toLowerCase(),
    ...(f.userOnly ? { userOnly: true } : {}),
  };
}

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

/** askValue: a value as a dialog shows it, quoted, and cut past 200 characters with a marker. */
function askValue(v: string): string {
  const r = Array.from(v);
  if (r.length <= 200) return goQuote(v);
  return `${goQuote(r.slice(0, 200).join(""))}… (${String(r.length - 200)} more characters not shown)`;
}

/** pageAsks: an untrusted caller's change waits for the user's yes, which the confirmed re-invoke carries. */
export function pageAsks(ctx: UiContext | undefined, command: string, title: string, label: string, ask: string): void {
  if (callerUntrusted(ctx) && !confirmedIn(ctx)) throw new ConfirmNeeded(command, title, ask, label);
}

/** settingChange: a user-only setting refuses all but the user; any other asks a page's user first. */
function settingChange(world: World, ctx: UiContext | undefined, f: Field, command: string, title: string, label: string, ask: string): void {
  if (f.userOnly && !callerIsUser(ctx)) {
    let place = "Settings";
    const page = world.settings.pages().find((p) => p.id === f.page);
    if (page) place += ` → ${page.title}`;
    if (f.title) place += ` → ${f.title}`;
    throw new CommandError("unavailable", `${f.key} can only be changed by hand, in ${place}; a command from a thread (its terminal too), a page or a plugin cannot change it`, true);
  }
  pageAsks(ctx, command, title, label, ask);
}

/** The field of key, or the daemon's refusal of a key it does not know. */
function field(world: World, key: string): Field {
  const f = world.settings.fields().find((x) => x.key === key);
  if (!f) throw new CommandError("invalid", `unknown setting ${goQuote(key)} (run \`code-foundry settings get\` to list them)`);
  return f as Field;
}

function restartNote(f: Field): string {
  return f.restartRequired ? " (applies after a daemon restart)" : "";
}

function out(message: string, json: unknown, warnings: string[]): Promise<InvokeOut> {
  return Promise.resolve({ message, resultJson: goJSON(json), ...(warnings.length ? { warnings } : {}) });
}

export function settingsCommands(world: World): CommandEntry[] {
  return [
    verb("settings.get", {
      run: (_ctx, a) => {
        const key = a.key ?? "";
        const f = key ? field(world, key) : undefined;
        const snap = world.settings.snapshot();
        const vals = snap.values ?? {};
        const warnings = settingsWarnings(snap, key);
        if (f) return out(vals[key] ?? "", settingValue(f, vals[key] ?? ""), warnings);
        const fields = world.settings.fields() as Field[];
        return out(
          fields.map((x) => `${x.key} = ${goQuote(vals[x.key] ?? "")}`).join("\n"),
          fields.map((x) => settingValue(x, vals[x.key] ?? "")),
          warnings,
        );
      },
    }),
    verb("settings.set", {
      run: (ctx, a) => {
        const key = a.key ?? "";
        const f = field(world, key);
        settingChange(world, ctx, f, "settings.set", "Change Setting", "Change", `Change ${key} to ${askValue(a.value ?? "")}?`);
        const snap = world.settings.update({ [key]: a.value ?? "" });
        const v = snap.values?.[key] ?? "";
        return out(`${key} = ${goQuote(v)}${restartNote(f)}`, settingValue(f, v), settingsWarnings(snap, ""));
      },
    }),
    verb("settings.reset", {
      run: (ctx, a) => {
        const key = a.key ?? "";
        const f = field(world, key);
        settingChange(world, ctx, f, "settings.reset", "Reset Setting", "Reset", `Reset ${key} to its default, ${askValue(f.defaultValue)}?`);
        const snap = world.settings.update({ [key]: "" });
        const v = snap.values?.[key] ?? "";
        return out(`${key} = ${goQuote(v)} (default)${restartNote(f)}`, settingValue(f, v), settingsWarnings(snap, ""));
      },
    }),
    verb("settings.path", {
      run: () => {
        const p = world.settings.snapshot().path ?? "";
        return out(p, { path: p }, []);
      },
    }),
    verb("settings.reveal", {
      run: () => `revealed ${world.settings.snapshot().path ?? ""}`,
    }),
  ];
}
