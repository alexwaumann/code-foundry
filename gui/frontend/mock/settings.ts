/**
 * Mock settings store. The schema is the daemon's own (mock/gen.ts: its groups, static
 * fields and pages as generated from internal/store/settings) plus one keybinding field per
 * bindable command registered now, as the daemon adds them; validation mirrors Field.parse closely enough for the UI's error paths. "Hand edits" to
 * the file are simulated with POST /__mock/settings/external?<key>=<value>[&loadError=…].
 */
import type { MessageInitShape } from "@bufbuild/protobuf";
import { SettingType, type SettingFieldSchema, type SettingsSnapshotSchema } from "../src/gen/codefoundry/v1/settings_pb";
import { noKeybinding, SETTING_GROUPS, SETTING_PAGES, STATIC_SETTING_FIELDS } from "./gen";
import { MODELS } from "./models";
import { checkIncludeSetting } from "./includeIgnored";
import { FIXTURE_REGISTRY } from "./pluginRegistry";

type FieldInit = MessageInitShape<typeof SettingFieldSchema> & { key: string; type: SettingType; defaultValue: string; group: string; page: string; section: string };
/** A SettingPage init, kept plain so pages() can spread it. */
type PageInit = { id: string; title: string; description?: string; sections?: { id: string; title: string; description?: string }[] };
export type SettingsSnapshotInit = MessageInitShape<typeof SettingsSnapshotSchema>;

export interface MockCommandInfo {
  name: string;
  title: string;
  category: string;
  description: string;
  keybindings: string[];
  noPalette?: boolean;
}

export const PATH = "/Users/dev/.code-foundry/settings.toml";

/** settings.Groups, as the daemon lists them. */
export const groups = [...SETTING_GROUPS];

/** The daemon's fields less the keybinding ones (fieldsFor before the user's themes). */
const staticFields: FieldInit[] = STATIC_SETTING_FIELDS.map((f) => ({ ...f }));

/** settings.Pages; pages() fills the keybindings page's sections. */
const staticPages: PageInit[] = SETTING_PAGES.map((p) => ({ id: p.id, title: p.title, description: p.description, sections: p.sections.map((x) => ({ id: x.id, title: x.title, description: x.description })) }));

const S = SettingType;

export const MODEL_VALUES: string[] = MODELS.map((m) => m.value);

/** Thread.context_window: the registry's window for a model value, 0 when it is not listed. */
export function contextWindow(model: string): bigint {
  return BigInt(MODELS.find((m) => m.value === model)?.contextWindow ?? 0);
}

/** A category's keybindings section id ("Pull Request" -> "pull-request"). */
function categorySection(category: string): string {
  return category.trim().toLowerCase().replaceAll(" ", "-");
}

/** checkModelList: a comma-separated list of model registry values, at least one, each once. */
export function checkModelList(v: string): void {
  const ids = v.split(",").map((p) => p.trim()).filter(Boolean);
  if (ids.length === 0) throw new Error("want at least one model id");
  ids.forEach((id, i) => {
    if (!MODEL_VALUES.includes(id)) throw new Error(`unknown model ${JSON.stringify(id)}; want ids from ${MODEL_VALUES.map((m) => JSON.stringify(m)).join(", ")}`);
    if (ids.slice(0, i).includes(id)) throw new Error(`model ${JSON.stringify(id)} is listed twice`);
  });
}

/** Field.check beyond the type's parse, by key. */
const checks: Record<string, (v: string) => void> = { "ember.worker_models": checkModelList, "files.include_ignored": checkIncludeSetting };

const reserved = new Set([
  "cmd+k", "cmd+b", "cmd+1", "cmd+2", "cmd+3", "cmd+4", "cmd+5", "cmd+6", "cmd+7", "cmd+8", "cmd+9",
  "cmd+ctrl+1", "cmd+ctrl+2", "cmd+ctrl+3", "cmd+ctrl+4", "cmd+ctrl+5", "cmd+ctrl+6", "cmd+ctrl+7", "cmd+ctrl+8", "cmd+ctrl+9",
  "cmd+=", "cmd+shift+=", "cmd+-", "cmd+0", "cmd+c", "cmd+v", "cmd+x", "cmd+a", "cmd+z", "cmd+shift+z", "cmd+shift+c", "cmd+q",
  "cmd+h", "cmd+alt+h", "cmd+m", "cmd+ctrl+f",
]);

const order = ["cmd", "ctrl", "alt", "shift"];
function normalize(chord: string): string | null {
  const parts = chord.trim().toLowerCase().split("+");
  const key = parts.pop();
  if (!key) return null;
  const alias: Record<string, string> = { meta: "cmd", command: "cmd", control: "ctrl", opt: "alt", option: "alt" };
  const mods = [...new Set(parts.map((p) => alias[p] ?? p))];
  if (mods.some((m) => !order.includes(m))) return null;
  mods.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return [...mods, key].join("+");
}

function without(r: Record<string, string>, key: string): Record<string, string> {
  return Object.fromEntries(Object.entries(r).filter(([k]) => k !== key));
}

export class SettingsValidation extends Error {
  constructor(readonly issues: { key: string; message: string }[]) {
    super(`invalid settings: ${issues.map((i) => `${i.key}: ${i.message}`).join("; ")}`);
  }
}

/**
 * The "file" the mock starts from: the fixture registry configured explicitly
 * (plugins.registries is empty by default), so Browse has something to list.
 */
function initialRaw(): Record<string, string> {
  return { "plugins.registries": FIXTURE_REGISTRY };
}

export class MockSettings {
  /** Values as written in the "file", by key. */
  raw: Record<string, string> = initialRaw();
  revision = 1;
  loadError = "";
  /** The user's themes of a scheme (world.ts wires mock/userThemes.ts): the theme slots list them first. */
  userThemes?: (scheme: "dark" | "light") => { id: string; name: string }[];
  /** Whether the backdrops folder has an image (world.ts wires mock/backdrops.ts); unset: only "" is missing. */
  backdropExists?: (name: string) => boolean;
  private readonly startup: Record<string, string>;

  constructor(
    private readonly commands: () => MockCommandInfo[],
    private readonly publish: (snap: SettingsSnapshotInit) => void,
  ) {
    this.startup = Object.fromEntries(staticFields.map((f) => [f.key, f.defaultValue]));
  }

  reset(): void {
    this.raw = initialRaw();
    this.loadError = "";
    this.revision = 1;
  }

  /** Bindable commands sorted like the palette: by category, then title. */
  private bindable(): MockCommandInfo[] {
    return this.commands()
      .filter((c) => !noKeybinding(c.name))
      .sort((a, b) => a.category.localeCompare(b.category) || a.title.localeCompare(b.title));
  }

  fields(): FieldInit[] {
    const kb = this.bindable().map<FieldInit>((c) => ({
      key: `keybindings.${c.name}`, group: "keybindings", page: "keybindings", section: categorySection(c.category), type: S.KEYBINDING,
      title: c.title.startsWith(`${c.category}: `) ? c.title.slice(c.category.length + 2) : c.title,
      description: c.description, defaultValue: normalize(c.keybindings[0] ?? "") ?? "", placeholder: c.name,
    }));
    return [...staticFields.map((f) => this.withUserThemes(f)), ...kb];
  }

  /** A theme slot's field with the user's themes first, as the daemon's withThemes. */
  private withUserThemes(f: FieldInit): FieldInit {
    const scheme = f.key === "appearance.theme_dark" ? "dark" : f.key === "appearance.theme_light" ? "light" : null;
    const user = scheme && this.userThemes ? this.userThemes(scheme) : [];
    if (user.length === 0) return f;
    return { ...f, enumValues: [...user.map((t) => t.id), ...(f.enumValues ?? [])], enumLabels: [...user.map((t) => t.name), ...(f.enumLabels ?? [])] };
  }

  /** staticPages with one keybindings section per category that has a bindable command. */
  pages(): PageInit[] {
    const cats = [...new Set(this.bindable().map((c) => c.category))];
    return staticPages.map((p) => (p.id === "keybindings" ? { ...p, sections: cats.map((c) => ({ id: categorySection(c), title: c })) } : p));
  }

  /** One static field's effective value, without the keybinding fields (which need the commands). */
  value(key: string): string {
    return this.raw[key] ?? staticFields.find((f) => f.key === key)?.defaultValue ?? "";
  }

  /** Effective values (defaults included). */
  values(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const f of this.fields()) {
      const v = this.raw[f.key] ?? f.defaultValue;
      // A theme slot naming a theme that is gone shows the default, as the daemon does.
      out[f.key] = f.key.startsWith("appearance.theme_") && !(f.enumValues ?? []).includes(v) ? f.defaultValue : v;
    }
    return out;
  }

  /** Effective chords by command (overrides applied); [] when unbound. */
  keybindings(): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    for (const c of this.commands()) {
      const o = this.raw[`keybindings.${c.name}`];
      out[c.name] = o === undefined ? c.keybindings : o === "none" ? [] : [o];
    }
    return out;
  }

  snapshot(): SettingsSnapshotInit {
    const values = this.values();
    const restartPending = staticFields.filter((f) => f.restartRequired && values[f.key] !== this.startup[f.key]).map((f) => f.key);
    return { values, path: PATH, revision: BigInt(this.revision), loadError: this.loadError, issues: [], restartPending };
  }

  private parse(f: FieldInit, v: string): string {
    switch (f.type) {
      case S.INT: {
        if (!/^-?\d+$/.test(v.trim())) throw new Error(`want an integer, got "${v}"`);
        const n = Number(v);
        if (n < Number(f.min) || n > Number(f.max)) throw new Error(`want ${String(f.min)} to ${String(f.max)}, got ${String(n)}`);
        return String(n);
      }
      case S.BOOL:
        if (v !== "true" && v !== "false") throw new Error(`want true or false, got "${v}"`);
        return v;
      case S.ENUM:
        if (!(f.enumValues ?? []).includes(v)) throw new Error(`want one of ${(f.enumValues ?? []).map((e) => JSON.stringify(e)).join(", ")}, got "${v}"`);
        return v;
      case S.PATH:
        if (!v.startsWith("/") && !v.startsWith("~")) throw new Error(`want an absolute path, got "${v}"`);
        return v;
      case S.KEYBINDING: {
        if (v.toLowerCase() === "none") return "none";
        const c = normalize(v);
        if (!c) throw new Error(`unknown key in "${v}"`);
        if (reserved.has(c)) throw new Error(`${c} is reserved by the app`);
        return c;
      }
      default:
        return v;
    }
  }

  update(partial: Record<string, string>): SettingsSnapshotInit {
    if (this.loadError) throw new Error(`settings file has a syntax error: ${this.loadError}`);
    const fields = new Map(this.fields().map((f) => [f.key, f]));
    let next = { ...this.raw };
    const issues: { key: string; message: string }[] = [];
    for (const [k, v] of Object.entries(partial)) {
      const f = fields.get(k);
      if (!f) {
        issues.push({ key: k, message: "unknown setting" });
        continue;
      }
      if (v === "") {
        next = without(next, k);
        continue;
      }
      try {
        next[k] = this.parse(f, v);
        checks[k]?.(next[k]);
      } catch (err) {
        issues.push({ key: k, message: (err as Error).message });
      }
    }
    // Collisions between effective chords.
    const owners = new Map<string, string>();
    for (const c of this.commands()) {
      const o = next[`keybindings.${c.name}`];
      for (const chord of o === undefined ? c.keybindings.map((k) => normalize(k) ?? k) : o === "none" ? [] : [o]) {
        const prev = owners.get(chord);
        if (prev && `keybindings.${c.name}` in partial) issues.push({ key: `keybindings.${c.name}`, message: `${chord} is already bound to ${prev}` });
        else if (prev && `keybindings.${prev}` in partial) issues.push({ key: `keybindings.${prev}`, message: `${chord} is already bound to ${c.name}` });
        else owners.set(chord, c.name);
      }
    }
    // Like the daemon's cross check (internal/store/settings, checkBackdropChoice).
    const choiceKey = ["appearance.backdrop", "appearance.backdrop_file"].find((k) => k in partial);
    const file = next["appearance.backdrop_file"] ?? "";
    if (choiceKey && next["appearance.backdrop"] === "custom") {
      if (file === "") issues.push({ key: choiceKey, message: "custom needs an image: add one under Settings › Appearance › Backdrop first" });
      else if (this.backdropExists && !this.backdropExists(file)) issues.push({ key: choiceKey, message: `custom needs an image, and "${file}" is not in the backdrops folder` });
    }
    if (issues.length > 0) throw new SettingsValidation(issues);
    this.raw = next;
    return this.changed();
  }

  /** A hand edit of the file: merge values ("" deletes a key), or set a parse error. */
  external(values: Record<string, string>, loadError: string | null): SettingsSnapshotInit {
    if (loadError !== null) this.loadError = loadError;
    else {
      this.loadError = "";
      for (const [k, v] of Object.entries(values)) {
        this.raw = v === "" ? without(this.raw, k) : { ...this.raw, [k]: v };
      }
    }
    return this.changed();
  }

  private changed(): SettingsSnapshotInit {
    this.revision++;
    const snap = this.snapshot();
    this.publish(snap);
    return snap;
  }
}
