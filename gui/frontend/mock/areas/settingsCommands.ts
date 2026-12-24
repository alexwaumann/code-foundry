/**
 * settings.get, settings.set, settings.reset, settings.file and settings.reveal, as
 * internal/command/commands_settings.go runs them over the mock's settings store.
 */
import type { SettingField } from "../../src/gen/codefoundry/v1/settings_pb";
import { verb, type CommandEntry } from "../command";
import { CommandError } from "../errors";
import type { InvokeOut } from "../gitops";
import { RENAMED } from "../gen";
import { callerIsUser, goQuote } from "../invoke";
import type { SettingsSnapshotInit } from "../settings";
import { parseTyped, publicSetting, typed } from "../settingValue";
import { type World } from "../world";
import type { UiContext } from "../../src/gen/codefoundry/v1/command_pb";

type Field = Pick<SettingField, "key" | "title" | "description" | "type" | "defaultValue" | "userOnly" | "page" | "restartRequired">;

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

/** The setting as settings.get has it now: settings.set's and settings.reset's --json. */
async function settingJson(world: World, key: string): Promise<unknown> {
  const vals = (await world.operationResult("settings.get", { keys: [key] })) as { items: unknown[] };
  return vals.items[0];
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
        const message = vals.items.map((v) => `${v.key} = ${v.hidden ? "(hidden)" : JSON.stringify(v.value)}`).join("\n");
        return out(message, Promise.resolve(vals), warnings);
      },
    }),
    verb("settings.set", {
      run: (ctx, a) => {
        const f = field(world, a.key ?? "");
        const { key } = f;
        settingChange(world, ctx, f);
        const snap = world.settings.update({ [key]: parseTyped(key, f.type, a.value ?? "") });
        return out(`${key} = ${shown(f, snap)}${restartNote(f)}`, settingJson(world, key), settingsWarnings(snap, ""));
      },
    }),
    verb("settings.reset", {
      run: (ctx, a) => {
        const f = field(world, a.key ?? "");
        const { key } = f;
        settingChange(world, ctx, f);
        const snap = world.settings.update({ [key]: "" });
        return out(`${key} = ${shown(f, snap)} (default)${restartNote(f)}`, settingJson(world, key), settingsWarnings(snap, ""));
      },
    }),
    verb("settings.file", {
      run: () => out(world.settings.snapshot().path ?? "", world.operationResult("settings.file"), []),
    }),
    verb("settings.reveal", {
      run: () => {
        const path = world.settings.snapshot().path ?? "";
        return Promise.resolve({ message: `revealed ${path}`, resultJson: JSON.stringify({ path }) });
      },
    }),
  ];
}
