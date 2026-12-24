/**
 * Mock settings store, as internal/store/settings: the schema is the daemon's own
 * (mock/gen.ts: its groups, static fields and pages) plus one keybinding field per bindable
 * command registered now, and every value is resolved as the daemon's resolveThemes does
 * (mock/settingsRules.ts: Field.parse, the named checks, the theme slots' fallback, the
 * keybinding overrides with their collisions and yields), so a value the app cannot use
 * shows its default and is listed in Issues. "Hand edits" to the file are simulated with
 * POST /__mock/settings/external?<key>=<value>[&loadError=…], a list as the file has it.
 */
import type { MessageInitShape } from "@bufbuild/protobuf";
import { SettingType, type SettingField, type SettingFieldSchema, type SettingsSnapshotSchema } from "../src/gen/codefoundry/v1/settings_pb";
import { CommandError } from "./errors";
import { listSetting, settingList } from "../src/lib/settingList";
import { callName, sameCall } from "./call";
import { callsOf, type CmdDef } from "./command";
import { RENAMED, SETTING_GROUPS, SETTING_PAGES, STATIC_SETTING_FIELDS } from "./gen";
import { MODELS } from "./models";
import { FIXTURE_REGISTRY } from "./pluginRegistry";
import { goQuote } from "./invoke";
import { KEYBINDING_NONE, fromFile, parseField, themeSlotFallback, themeSlotScheme, tryNormalizeChord, type SetTheme, type ThemeSet } from "./settingsRules";

type FieldInit = MessageInitShape<typeof SettingFieldSchema> & { key: string; type: SettingType; defaultValue: string; group: string; page: string; section: string };
/** A SettingPage init, kept plain so pages() can spread it. */
type PageInit = { id: string; title: string; description?: string; sections?: { id: string; title: string; description?: string }[] };
export type SettingsSnapshotInit = MessageInitShape<typeof SettingsSnapshotSchema>;

export const PATH = "/Users/dev/.code-foundry/settings.toml";

/** settings.Groups, as the daemon lists them. */
export const groups = [...SETTING_GROUPS];

/** The daemon's fields less the keybinding ones (fieldsFor before the user's themes). */
const staticFields: readonly SettingField[] = STATIC_SETTING_FIELDS;

/** settings.Pages; pages() fills the keybindings page's sections. */
const staticPages: PageInit[] = SETTING_PAGES.map((p) => ({ id: p.id, title: p.title, description: p.description, sections: p.sections.map((x) => ({ id: x.id, title: x.title, description: x.description })) }));

const KEYBINDING_PREFIX = "keybindings.";

/** The catalog's themes, as the daemon's theme slots list them before the user's (internal/theme). */
const CURATED_THEMES: SetTheme[] = staticFields.flatMap((f) => {
  const scheme = themeSlotScheme(f.key);
  return scheme ? f.enumValues.map((id, i) => ({ id, name: f.enumLabels[i] ?? id, scheme, user: false, from: "" })) : [];
});

export const MODEL_VALUES: string[] = MODELS.map((m) => m.value);

/** Thread.context_window: the registry's window for a model value, 0 when it is not listed. */
export function contextWindow(model: string): bigint {
  return BigInt(MODELS.find((m) => m.value === model)?.contextWindow ?? 0);
}

/** A category's keybindings section id ("Pull Request" -> "pull-request"). */
function categorySection(category: string): string {
  return category.trim().toLowerCase().replaceAll(" ", "-");
}

/** strings.Compare. */
function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export interface Issue {
  key: string;
  message: string;
}

/** dedupeIssues: the first of each equal issue, in order. */
function dedupe(issues: Issue[]): Issue[] {
  const seen = new Set<string>();
  return issues.filter((i) => {
    const k = `${i.key}\u0000${i.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** settings.ValidationError: a rejected Update, one issue per rejected key. */
export class SettingsValidation extends Error {
  constructor(readonly issues: Issue[]) {
    super(`invalid settings: ${issues.map((i) => `${i.key}: ${i.message}`).join("; ")}`);
  }
}

/** A keybinding field's call: a command, or one of its rows (settings.CommandInfo). */
interface BindInfo {
  /** The call as a person writes it. */
  name: string;
  title: string;
  category: string;
  description: string;
  keybindings: string[];
  noKeybinding: boolean;
  yield: boolean;
}

/** resolved: every field's effective value, the accepted (canonical) raw values, and the issues. */
interface Resolved {
  values: Record<string, string>;
  accepted: Record<string, string>;
  issues: Issue[];
  /** settings.Keybindings: the accepted overrides, and "none" for a default that yielded. */
  keybindings: Record<string, string>;
}

/**
 * The "file" the mock starts from: the fixture registry configured explicitly
 * (plugins.registries is empty by default), so Browse has something to list.
 */
function initialRaw(): Record<string, string> {
  return { "plugins.registries": listSetting([FIXTURE_REGISTRY]) };
}

export class MockSettings {
  /** Values as written in the "file", by key. */
  raw: Record<string, string> = initialRaw();
  revision = 1;
  loadError = "";
  /** The user's themes and those that went away (world.ts wires mock/userThemes.ts): the theme slots list them first. */
  userThemes?: () => { themes: Omit<SetTheme, "user">[]; gone: Map<string, string> };
  /** Whether the backdrops folder has an image (world.ts wires mock/backdrops.ts); unset: only "" is missing. */
  backdropExists?: (name: string) => boolean;
  /** Restart fields' values at the daemon's start (Open). */
  private startup: Record<string, string> = {};
  /** The last snapshot published, for refresh's sameState; undefined until one is. */
  private published: SettingsSnapshotInit | undefined;

  constructor(
    private readonly commands: () => CmdDef[],
    private readonly publish: (snap: SettingsSnapshotInit) => void,
  ) {
    this.reset();
  }

  reset(): void {
    this.raw = initialRaw();
    this.loadError = "";
    this.revision = 1;
    const values = this.resolveStatic(this.raw).values;
    this.startup = Object.fromEntries(staticFields.filter((f) => f.restartRequired).map((f) => [f.key, values[f.key] ?? ""]));
    this.published = undefined;
  }

  /** theme.Set: the curated themes and the user's. */
  themeSet(): ThemeSet {
    const user = this.userThemes?.() ?? { themes: [], gone: new Map<string, string>() };
    return {
      themes: [...user.themes.map((t) => ({ ...t, user: true })), ...CURATED_THEMES],
      gone: user.gone,
    };
  }

  /** settings.CommandInfos of every command registered now. */
  private bindInfo(): BindInfo[] {
    return this.commands().flatMap(callsOf).map((c) => ({
      name: c.call, title: c.title, category: c.category, description: c.description, keybindings: c.keybindings,
      noKeybinding: c.noKeybinding ?? false, yield: c.keybindingsYield ?? false,
    }));
  }

  /** Bindable calls sorted like the palette: by category, then title. */
  private bindable(): BindInfo[] {
    return this.bindInfo()
      .filter((c) => !c.noKeybinding)
      .sort((a, b) => cmp(a.category, b.category) || cmp(a.title, b.title));
  }

  /** sameKeys: every keybinding key in the one spelling; of two for one call, the one that has it counts. */
  private sameKeys(raw: Record<string, string>): Record<string, string> {
    const cmds = new Map(this.commands().map((c) => [c.name, c]));
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) {
      const same = this.keyOf(k, cmds);
      if (same !== k && raw[same]) continue;
      out[same] = v;
    }
    return out;
  }

  /** A setting's key as the fields have it: a keybinding's call may be spelled in another way. */
  keyOf(k: string, cmds = new Map(this.commands().map((c) => [c.name, c]))): string {
    if (!k.startsWith(KEYBINDING_PREFIX)) return k;
    const call = k.slice(KEYBINDING_PREFIX.length);
    return KEYBINDING_PREFIX + sameCall(cmds.get(callName(call)), call);
  }

  /** fieldsFor: the static fields with the theme slots' choices, the user's themes first. */
  private staticFieldsFor(set: ThemeSet): SettingField[] {
    return staticFields.map((f) => {
      const scheme = themeSlotScheme(f.key);
      if (!scheme) return f;
      const ofScheme = set.themes.filter((t) => t.scheme === scheme);
      return { ...f, enumValues: ofScheme.map((t) => t.id), enumLabels: ofScheme.map((t) => t.name) };
    });
  }

  fields(): FieldInit[] {
    const kb = this.bindable().map<FieldInit>((c) => ({
      key: `${KEYBINDING_PREFIX}${c.name}`, group: "keybindings", page: "keybindings", section: categorySection(c.category), type: SettingType.KEYBINDING,
      title: c.title.startsWith(`${c.category}: `) ? c.title.slice(c.category.length + 2) : c.title,
      description: c.description, defaultValue: c.keybindings[0] ? (tryNormalizeChord(c.keybindings[0]) ?? "") : "", placeholder: c.name,
    }));
    return [...this.staticFieldsFor(this.themeSet()).map((f): FieldInit => ({ ...f })), ...kb];
  }

  /** staticPages with one keybindings section per category that has a bindable command. */
  pages(): PageInit[] {
    const cats = [...new Set(this.bindable().map((c) => c.category))];
    return staticPages.map((p) => (p.id === "keybindings" ? { ...p, sections: cats.map((c) => ({ id: categorySection(c), title: c })) } : p));
  }

  /** resolveThemes over the static fields only: their values, accepted values and issues. */
  private resolveStatic(raw: Record<string, string>): Omit<Resolved, "keybindings"> {
    const set = this.themeSet();
    const values: Record<string, string> = {};
    const accepted: Record<string, string> = {};
    const issues: Issue[] = [];
    for (const f of this.staticFieldsFor(set)) {
      let v = f.defaultValue;
      const rv = raw[f.key];
      if (rv !== undefined && rv !== "") {
        try {
          v = parseField(f, rv, set);
          accepted[f.key] = v;
        } catch (err) {
          let msg = (err as Error).message;
          const fb = themeSlotFallback(set, f.key, rv);
          if (fb) {
            v = fb.value;
            msg += `; ${fb.why}`;
          }
          issues.push({ key: f.key, message: msg });
        }
      }
      values[f.key] = v;
    }
    return { values, accepted, issues };
  }

  /** resolveThemes: every field resolved, keybindings included; issues sorted by key, then message. */
  private resolve(raw: Record<string, string>): Resolved {
    const r = this.resolveStatic(raw);
    const kb = resolveKeybindings(this.sameKeys(raw), this.bindInfo());
    for (const [name, c] of Object.entries(kb.over)) r.accepted[`${KEYBINDING_PREFIX}${name}`] = c;
    const keybindings: Record<string, string> = { ...kb.over };
    for (const name of kb.yielded) keybindings[name] = KEYBINDING_NONE;
    Object.assign(r.values, kb.values);
    r.issues.push(...kb.issues);
    for (const k of Object.keys(raw)) {
      if (!(k in r.values) && !k.startsWith(KEYBINDING_PREFIX)) r.issues.push({ key: k, message: "unknown setting" });
    }
    r.issues.sort((a, b) => cmp(a.key, b.key) || cmp(a.message, b.message));
    return { ...r, keybindings };
  }

  /** One static field's effective value, without the keybinding fields (which need the commands). */
  value(key: string): string {
    return this.resolveStatic(this.raw).values[key] ?? "";
  }

  /** A list setting's items. */
  list(key: string): string[] {
    return settingList(this.value(key));
  }

  /** Effective values (defaults included). */
  values(): Record<string, string> {
    return this.resolve(this.raw).values;
  }

  /** Effective chords by call (Registry.SetOverrides of settings.Keybindings); [] when unbound. */
  keybindings(): Record<string, string[]> {
    const kb = this.resolve(this.raw).keybindings;
    const out: Record<string, string[]> = {};
    for (const c of this.bindInfo()) {
      const o = kb[c.name];
      out[c.name] = o === undefined ? c.keybindings : o === KEYBINDING_NONE ? [] : [o];
    }
    return out;
  }

  snapshot(): SettingsSnapshotInit {
    const r = this.resolve(this.raw);
    const restartPending = staticFields.filter((f) => f.restartRequired && r.values[f.key] !== this.startup[f.key]).map((f) => f.key);
    return { values: r.values, path: PATH, revision: BigInt(this.revision), loadError: this.loadError, issues: r.issues, restartPending };
  }

  /**
   * Store.Update: a partial change ("" resets a key) validated as a whole. Unknown keys and
   * invalid values in partial are refused (SettingsValidation); those already in the file
   * stay in it. While the file does not parse nothing is written.
   */
  update(partial: Record<string, string>): SettingsSnapshotInit {
    if (this.loadError) throw new CommandError("unavailable", `settings file has a syntax error: ${this.loadError}; fix ${PATH} by hand first`);
    const known = new Set(this.fields().map((f) => f.key));
    const bad: Issue[] = [];
    partial = this.sameKeys(partial);
    const next = this.sameKeys(this.raw);
    for (const [k, v] of Object.entries(partial)) {
      if (!known.has(k)) {
        bad.push({ key: k, message: k.startsWith(KEYBINDING_PREFIX) ? unknownCall(this.bindInfo(), k.slice(KEYBINDING_PREFIX.length)) : "unknown setting" });
        continue;
      }
      if (v === "") Reflect.deleteProperty(next, k);
      else next[k] = v;
    }
    const before = this.snapshot();
    const r = this.resolve(next);
    for (const is of r.issues) if (is.key in partial) bad.push(is);
    bad.push(...this.crossIssues(partial, r.values));
    if (bad.length > 0) {
      bad.sort((a, b) => cmp(a.key, b.key));
      throw new SettingsValidation(dedupe(bad));
    }
    // fileValues: the accepted values, and the raw text of every key with an issue.
    const keep = { ...r.accepted };
    for (const is of r.issues) {
      const v = next[is.key];
      if (v !== undefined && v !== "") keep[is.key] = v;
    }
    this.raw = keep;
    return this.changed(before);
  }

  /** crossIssues: checkBackdropChoice, reported on the first of its keys partial sets. */
  private crossIssues(partial: Record<string, string>, values: Record<string, string>): Issue[] {
    const key = ["appearance.backdrop", "appearance.backdrop_file"].find((k) => k in partial);
    if (!key || values["appearance.backdrop"] !== "custom") return [];
    const file = values["appearance.backdrop_file"] ?? "";
    if (file === "") return [{ key, message: "custom needs an image: add one under Settings › Appearance › Backdrop first" }];
    if (this.backdropExists && !this.backdropExists(file)) return [{ key, message: `custom needs an image, and "${file}" is not in the backdrops folder` }];
    return [];
  }

  /** A hand edit of the file: merge values ("" deletes a key), or set a parse error (the values before stay). */
  external(values: Record<string, string>, loadError: string | null): SettingsSnapshotInit {
    const before = this.snapshot();
    if (loadError !== null) this.loadError = loadError;
    else {
      this.loadError = "";
      const next = { ...this.raw };
      for (const [k, text] of Object.entries(values)) {
        const v = fromFile(k, text);
        if (v === "") Reflect.deleteProperty(next, k);
        else next[k] = v;
      }
      this.raw = next;
    }
    return this.changed(before);
  }

  /**
   * What the resolution reads changed outside the file (the user's themes): re-resolve and
   * publish when that changes anything observable (Store.SetThemes).
   */
  refresh(): void {
    if (this.published) this.changed(this.published);
  }

  /** publishLocked: publish the next snapshot unless it is the same state as before (sameState), which keeps the revision. */
  private changed(before: SettingsSnapshotInit): SettingsSnapshotInit {
    const cur = this.snapshot();
    if (sameState(before, cur)) return before;
    this.revision++;
    const snap = { ...cur, revision: BigInt(this.revision) };
    this.published = snap;
    this.publish(snap);
    return snap;
  }
}

/** sameState: the same values, load error, issues and restart set (the revision aside). */
function sameState(a: SettingsSnapshotInit, b: SettingsSnapshotInit): boolean {
  const av = a.values ?? {};
  const bv = b.values ?? {};
  const ak = Object.keys(av);
  if (ak.length !== Object.keys(bv).length || ak.some((k) => av[k] !== bv[k])) return false;
  if ((a.loadError ?? "") !== (b.loadError ?? "")) return false;
  const ai = (a.issues ?? []).map((i) => `${i.key ?? ""}\u0000${i.message ?? ""}`).join("\n");
  const bi = (b.issues ?? []).map((i) => `${i.key ?? ""}\u0000${i.message ?? ""}`).join("\n");
  return ai === bi && (a.restartPending ?? []).join("\n") === (b.restartPending ?? []).join("\n");
}

/** effectiveChords: c's canonical chords after its override, if any. */
function effectiveChords(c: BindInfo, over: Record<string, string>): string[] {
  const o = over[c.name];
  if (o !== undefined) return o === KEYBINDING_NONE ? [] : [o];
  return c.keybindings.map((k) => tryNormalizeChord(k)).filter((k): k is string => k !== undefined);
}

/** overriddenChords: each chord an accepted override binds, to its command. */
function overriddenChords(over: Record<string, string>): Map<string, string> {
  const taken = new Map<string, string>();
  for (const [name, c] of Object.entries(over)) if (c !== KEYBINDING_NONE) taken.set(c, name);
  return taken;
}

/** yieldTo: c's effective chords, less those an override binds elsewhere when c's defaults yield. */
function yieldTo(c: BindInfo, over: Record<string, string>, taken: Map<string, string>): string[] {
  const chords = effectiveChords(c, over);
  if (c.name in over || !c.yield) return chords;
  return chords.filter((ch) => !taken.get(ch));
}

/** unknownCall: why a keybinding for a call that is not there is refused. */
function unknownCall(cmds: BindInfo[], call: string): string {
  if (RENAMED[call]) return RENAMED[call];
  const name = callName(call);
  const rows = cmds.filter((c) => callName(c.name) === name && !c.noKeybinding).map((c) => goQuote(c.name));
  if (name === call || rows.length === 0) return `unknown command ${goQuote(call)}`;
  return `${goQuote(call)} cannot have a keybinding: want one of ${rows.join(", ")}`;
}

/**
 * resolveKeybindings: each override parses (or is "none"), names a registered bindable
 * command and collides with no other command's effective chord; a rejected one is an
 * issue and the command keeps its default. Colliding overrides are dropped until none
 * collide. A yielding default gives way to an override that takes its chord.
 */
function resolveKeybindings(raw: Record<string, string>, cmds: BindInfo[]): { over: Record<string, string>; yielded: string[]; values: Record<string, string>; issues: Issue[] } {
  const known = new Map(cmds.map((c) => [c.name, c]));
  const over: Record<string, string> = {};
  const issues: Issue[] = [];
  const field = { key: "", type: SettingType.KEYBINDING } as SettingField;
  for (const [k, v] of Object.entries(raw)) {
    if (!k.startsWith(KEYBINDING_PREFIX) || v === "") continue;
    const name = k.slice(KEYBINDING_PREFIX.length);
    const ci = known.get(name);
    if (!ci) {
      issues.push({ key: k, message: unknownCall(cmds, name) });
      continue;
    }
    if (ci.noKeybinding) {
      issues.push({ key: k, message: `${name} cannot have a keybinding` });
      continue;
    }
    try {
      over[name] = parseField(field, v, { themes: [], gone: new Map() });
    } catch (err) {
      issues.push({ key: k, message: (err as Error).message });
    }
  }
  for (;;) {
    const owners = new Map<string, string[]>();
    const taken = overriddenChords(over);
    for (const c of cmds) {
      for (const chord of yieldTo(c, over, taken)) owners.set(chord, [...(owners.get(chord) ?? []), c.name]);
    }
    const drop: string[] = [];
    for (const [chord, names] of owners) {
      // Commands that share a default keep sharing it when one is set to it by hand.
      if (names.length < 2 || names.every((n) => effectiveChords(known.get(n) as BindInfo, {}).includes(chord))) continue;
      for (const n of names) {
        if (!(n in over)) continue;
        issues.push({ key: `${KEYBINDING_PREFIX}${n}`, message: `${chord} is already bound to ${names.filter((o) => o !== n).join(", ")}` });
        drop.push(n);
      }
    }
    if (drop.length === 0) break;
    for (const n of drop) Reflect.deleteProperty(over, n);
  }
  const values: Record<string, string> = {};
  const yielded: string[] = [];
  const taken = overriddenChords(over);
  for (const c of cmds) {
    if (c.noKeybinding) continue;
    let v = c.keybindings[0] ? (tryNormalizeChord(c.keybindings[0]) ?? "") : "";
    if (!(c.name in over) && c.yield) {
      const left = yieldTo(c, over, taken);
      if (left.length === 0 && v !== "") {
        v = KEYBINDING_NONE;
        yielded.push(c.name);
      } else if (left.length > 0) v = left[0] ?? v;
    }
    values[`${KEYBINDING_PREFIX}${c.name}`] = v;
  }
  for (const [name, c] of Object.entries(over)) values[`${KEYBINDING_PREFIX}${name}`] = c;
  return { over, yielded, values, issues: dedupe(issues) };
}
