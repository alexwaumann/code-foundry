/**
 * How the daemon's settings store validates a value (internal/store/settings: Field.parse,
 * the named field checks, resolveThemes, resolveKeybindings) and parses a chord
 * (internal/command/chord.go). The tables (the chord syntax, the reserved chords, which
 * check each field runs) are the daemon's, as cmd/mockgen writes them
 * (mock/gen/settings-rules.json); the checks themselves are ported here by name.
 */
import { SettingType, type SettingField } from "../src/gen/codefoundry/v1/settings_pb";
import { listSetting } from "../src/lib/settingList";
import rules from "./gen/settings-rules.json";
import { HOME } from "./filesystem";
import { checkIncludeSetting } from "./includeIgnored";
import { expandPath, goQuote } from "./invoke";
import { MODELS } from "./models";
import { decodeList } from "./settingValue";

const chords = rules.chords;
const keyPattern = new RegExp(chords.keyPattern);
const functionKey = new RegExp(chords.functionKey);

/** command.ReservedChords. */
export const RESERVED_CHORDS: readonly string[] = chords.reserved;

/** command.NormalizeChord: the canonical chord, or the daemon's error. */
export function normalizeChord(raw: string): string {
  const s = raw.trim().toLowerCase();
  if (s === "") throw new Error("empty chord");
  // "cmd++" is cmd and the "+" key.
  const parts = s.endsWith("++") ? [...s.slice(0, -2).split("+"), "+"] : s.split("+");
  let key = (parts[parts.length - 1] ?? "").trim();
  key = (chords.keyAliases as Record<string, string>)[key] ?? key;
  // The + key is shift+= on a US layout; the GUI matches physical keys.
  if (key === "+") key = "=";
  if (!keyPattern.test(key)) throw new Error(`unknown key ${goQuote(key)}`);
  const mods: string[] = [];
  for (const p of parts.slice(0, -1)) {
    const m = (chords.modifiers as Record<string, string>)[p.trim()];
    if (!m) throw new Error(`unknown modifier ${goQuote(p)}`);
    if (!mods.includes(m)) mods.push(m);
  }
  mods.sort((a, b) => chords.modifierOrder.indexOf(a) - chords.modifierOrder.indexOf(b));
  return [...mods, key].join("+");
}

/** NormalizeChord, or undefined when it does not parse. */
export function tryNormalizeChord(raw: string): string | undefined {
  try {
    return normalizeChord(raw);
  } catch {
    return undefined;
  }
}

/** command.ValidateBinding: it parses, is not reserved, and has a modifier unless it is a function key. */
export function validateBinding(raw: string): string {
  const c = normalizeChord(raw);
  if (RESERVED_CHORDS.includes(c)) throw new Error(`${c} is reserved by the app`);
  const bare = c.startsWith("shift+") ? c.slice("shift+".length) : c;
  if (!bare.includes("+") && !functionKey.test(bare)) throw new Error(`${c} needs cmd, ctrl, or alt (a bare key would steal typing)`);
  return c;
}

/** settings.KeybindingNone. */
export const KEYBINDING_NONE = "none";

const FILE_LISTS: Readonly<Record<string, { spaces?: boolean; none?: boolean }>> = rules.fileLists;

/** What the text of a settings file is for key: a list's items as they travel (listText.decode), any other text as it is. */
export function fromFile(key: string, text: string): string {
  const form = FILE_LISTS[key];
  if (!form || text === "") return text;
  if (form.none && text.trim().toLowerCase() === "none") return listSetting([]);
  return listSetting(
    text
      .split(form.spaces ? /[,\s]+/ : ",")
      .map((x) => x.trim())
      .filter(Boolean),
  );
}

/** Field.parseList: the items trimmed, blanks dropped, checked, and such as the file can have (listText.holds). */
function parseList(key: string, v: string): string {
  const items = decodeList(v)
    .map((x) => x.trim())
    .filter(Boolean);
  const name = (rules.fieldChecks as Record<string, string>)[key];
  if (name) LIST_CHECKS[name]?.(items);
  const form = FILE_LISTS[key];
  if (form?.none && items.length === 1 && items[0]?.toLowerCase() === "none") throw new Error(`${goQuote(items[0])} cannot be the only item: the settings file has it for an empty list`);
  if (items.some((x) => (form?.spaces ? /[,\s]/ : /,/).test(x))) {
    throw new Error(form?.spaces ? "an item has a comma or a space, which separate items" : "an item has a comma, which separates items");
  }
  return listSetting(items);
}

/** enumList: each value quoted, comma-separated. */
export function enumList(vals: readonly string[]): string {
  return vals.map(goQuote).join(", ");
}

function checkModelList(ids: string[]): void {
  if (ids.length === 0) throw new Error("want at least one model id");
  const values = MODELS.map((m) => m.value);
  ids.forEach((id, i) => {
    if (!values.includes(id)) throw new Error(`unknown model ${goQuote(id)}; want ids from ${enumList(values)}`);
    if (ids.slice(0, i).includes(id)) throw new Error(`model ${goQuote(id)} is listed twice`);
  });
}

const BRANCH_PREFIX_NONE = "none";

function checkBranchPrefix(v: string): void {
  if (v === BRANCH_PREFIX_NONE) return;
  const p = v.replace(/^\/+|\/+$/g, "");
  if (p === "" || /[^A-Za-z0-9._/-]/.test(p) || p.startsWith("-") || p.startsWith(".") || p.includes("..") || p.includes("//") || p.endsWith(".lock") || p.endsWith(".")) {
    throw new Error(`want letters, digits, -, _, . and / (or ${BRANCH_PREFIX_NONE} for no prefix), got ${goQuote(v)}`);
  }
}

/**
 * The fixture's executables and directories, for checkExecutable: the mock has no disk to
 * stat, so these stand for what the daemon would find there.
 */
const EXECUTABLES = new Set(["/usr/local/bin/claude", "/opt/homebrew/bin/claude", `${HOME}/.local/bin/claude`, "/usr/local/bin/gh", "/opt/homebrew/bin/gh"]);
const DIRECTORIES = new Set(["/", "/usr", "/usr/local", "/usr/local/bin", "/opt", "/opt/homebrew", "/opt/homebrew/bin", "/Users", HOME, `${HOME}/.local`, `${HOME}/.local/bin`]);

function checkExecutable(v: string): void {
  const p = expandPath(v);
  if (EXECUTABLES.has(p)) return;
  if (DIRECTORIES.has(p)) throw new Error(`${p} is not an executable file`);
  throw new Error(`${p} does not exist`);
}

function checkBackdropFile(v: string): void {
  if (v === "") return;
  if (/[/\\]/.test(v) || v.startsWith(".")) throw new Error(`want a file name in the backdrops folder, got ${goQuote(v)}`);
}

const REPO_PATTERN = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;

function isLoopback(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "");
  return h.toLowerCase() === "localhost" || /^127\.\d+\.\d+\.\d+$/.test(h) || h === "::1";
}

/** registry.ParseLocation's refusals (a URL that parses is all the setting needs). */
function parseLocation(raw: string): string {
  let s = raw.trim();
  if (s === "") throw new Error("empty registry URL");
  if (REPO_PATTERN.test(s) && !s.includes(":")) s = `https://github.com/${s}`;
  // url.Parse takes a string without a scheme as a path: refused below for its empty scheme.
  if (!/^[A-Za-z][A-Za-z0-9+.-]*:/.test(s)) {
    if (s.startsWith(":")) throw new Error(`registry ${goQuote(raw)}: parse ${goQuote(s)}: missing protocol scheme`);
    if ((s.split("/")[0] ?? "").includes(":")) throw new Error(`registry ${goQuote(raw)}: parse ${goQuote(s)}: first path segment in URL cannot contain colon`);
    const esc = /%(?![0-9A-Fa-f]{2})/.exec(s);
    if (esc) throw new Error(`registry ${goQuote(raw)}: parse ${goQuote(s)}: invalid URL escape ${goQuote(s.slice(esc.index, esc.index + 3))}`);
    throw new Error(`registry ${goQuote(raw)}: scheme "": want https`);
  }
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw new Error(`registry ${goQuote(raw)}: parse ${goQuote(s)}: invalid URI for request`);
  }
  const scheme = u.protocol.slice(0, -1);
  if (scheme === "https") {
    if (u.host === "") throw new Error(`registry ${goQuote(raw)}: no host`);
  } else if (scheme === "http") {
    if (!isLoopback(u.hostname)) throw new Error(`registry ${goQuote(raw)}: plain http only for localhost; use https`);
  } else throw new Error(`registry ${goQuote(raw)}: scheme ${goQuote(scheme)}: want https`);
  if (u.username || u.password || u.search || u.hash) throw new Error(`registry ${goQuote(raw)}: no credentials, query or fragment`);
  if (["github.com", "www.github.com"].includes(u.host.toLowerCase())) {
    const parts = u.pathname.replace(/^\/+|\/+$/g, "").split("/");
    if (parts.length !== 2 || scheme !== "https") throw new Error(`registry ${goQuote(raw)}: want https://github.com/<owner>/<repo>`);
    const repo = `${parts[0] ?? ""}/${(parts[1] ?? "").replace(/\.git$/, "")}`;
    if (!REPO_PATTERN.test(repo)) throw new Error(`registry ${goQuote(raw)}: ${goQuote(repo)} is not owner/repo`);
  }
  return s;
}

/** registry.ParseList's errors, joined as errors.Join joins them (one per line). */
function checkRegistries(urls: string[]): void {
  const errs: string[] = [];
  for (const u of urls) {
    try {
      parseLocation(u);
    } catch (err) {
      errs.push((err as Error).message);
    }
  }
  if (errs.length > 0) throw new Error(errs.join("\n"));
}

const SNOOZE_EVENTS: readonly string[] = rules.snoozePullRequestEvents;
const SNOOZE_PLUGIN_EVENT = /^plugin:[a-z0-9][a-z0-9-]{0,63}\/[a-z0-9-]{1,64}$/;

function checkSnoozeEvents(words: string[]): void {
  for (const w of words) {
    if (!SNOOZE_EVENTS.includes(w) && !SNOOZE_PLUGIN_EVENT.test(w)) {
      throw new Error(`${goQuote(w)} is not a pull request event (${SNOOZE_EVENTS.join(", ")}) or plugin:<plugin>/<source>`);
    }
  }
}

/** Each named check (settings.namedChecks), ported. */
const NAMED_CHECKS: Record<string, (v: string) => void> = {
  branchPrefix: checkBranchPrefix,
  executable: checkExecutable,
  backdropFile: checkBackdropFile,
  pluginView: (v) => {
    if (v && !/^plugin\.[a-z][a-z0-9]*(-[a-z0-9]+)*\.[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(v)) throw new Error("choose plugin.<name>.<surface> or leave empty for Code Foundry's own view");
  },
};

/** Those of the lists (Field.checkList). */
const LIST_CHECKS: Record<string, (items: string[]) => void> = {
  modelList: checkModelList,
  fonts: (fonts) => {
    if (fonts.length === 0) throw new Error("want at least one font");
  },
  registries: checkRegistries,
  pausedBackground: (names) => {
    for (const name of names) {
      if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) throw new Error(`"${name}" is not a plugin name`);
    }
  },
  snoozeEvents: checkSnoozeEvents,
  includeIgnored: checkIncludeSetting,
};

for (const [key, name] of Object.entries(rules.fieldChecks)) {
  if (!NAMED_CHECKS[name] && !LIST_CHECKS[name]) throw new Error(`mock/settingsRules.ts: ${key} runs the daemon's check ${name}, which the mock has not ported`);
}

/** Field.check of a key: undefined when the field has none. */
export function fieldCheck(key: string): ((v: string) => void) | undefined {
  const name = (rules.fieldChecks as Record<string, string>)[key];
  return name ? NAMED_CHECKS[name] : undefined;
}

/** A theme the slots can name (theme.Set): curated or the user's. */
export interface SetTheme {
  id: string;
  name: string;
  scheme: string;
  user: boolean;
  /** A user theme's From. */
  from: string;
}

/** theme.Set: the themes, and the user themes that went away (id -> from). */
export interface ThemeSet {
  themes: SetTheme[];
  gone: Map<string, string>;
}

/** theme.Set.Check: why id cannot fill the scheme's slot. */
export function themeCheck(set: ThemeSet, id: string, scheme: string): Error | undefined {
  const t = set.themes.find((x) => x.id === id);
  const ids = set.themes.filter((x) => x.scheme === scheme).map((x) => x.id);
  if (!t) {
    if (set.gone.has(id)) return new Error(`theme ${goQuote(id)} is gone: its file in the themes directory was deleted or no longer reads`);
    return new Error(`unknown theme ${goQuote(id)}; ${scheme} themes are ${enumList(ids)}`);
  }
  if (t.scheme !== scheme) return new Error(`${t.name} (${goQuote(id)}) is a ${t.scheme} theme; the ${scheme} theme must be one of ${enumList(ids)}`);
  return undefined;
}

/** theme.Set.Fallback: the theme a slot naming a gone user theme (or one of the other scheme) shows; "" for none. */
function themeFallback(set: ThemeSet, id: string, scheme: string): string {
  const seen = new Set<string>();
  for (let cur = id; !seen.has(cur); ) {
    seen.add(cur);
    let from = set.gone.get(cur);
    let gone = from !== undefined;
    const t = set.themes.find((x) => x.id === cur);
    if (t?.user && t.scheme !== scheme) {
      from = t.from;
      gone = true;
    }
    if (!gone || !from) return "";
    if (set.themes.some((x) => x.id === from && x.scheme === scheme)) return from;
    cur = from;
  }
  return "";
}

/** The scheme of a theme slot's key; "" for any other key. */
export function themeSlotScheme(key: string): string {
  return key === "appearance.theme_dark" ? "dark" : key === "appearance.theme_light" ? "light" : "";
}

/** Field.parse: a non-empty raw value validated and canonicalised, or the daemon's error. */
export function parseField(f: SettingField, v: string, set: ThemeSet): string {
  let out: string;
  switch (f.type) {
    case SettingType.BOOL:
      if (["1", "t", "T", "TRUE", "true", "True"].includes(v)) out = "true";
      else if (["0", "f", "F", "FALSE", "false", "False"].includes(v)) out = "false";
      else throw new Error(`want true or false, got ${goQuote(v)}`);
      break;
    case SettingType.INT: {
      // strconv.Atoi of the trimmed value.
      const t = v.trim();
      if (!/^[+-]?\d+$/.test(t) || !Number.isSafeInteger(Number(t))) throw new Error(`want an integer, got ${goQuote(v)}`);
      const n = Number(t);
      if (n < Number(f.min) || n > Number(f.max)) throw new Error(`want ${String(f.min)} to ${String(f.max)}, got ${String(n)}`);
      out = String(n);
      break;
    }
    case SettingType.ENUM:
      if (!f.enumValues.includes(v)) {
        const scheme = themeSlotScheme(f.key);
        const unlisted = scheme ? themeCheck(set, v, scheme) : undefined;
        if (unlisted) throw unlisted;
        throw new Error(`want one of ${enumList(f.enumValues)}, got ${goQuote(v)}`);
      }
      out = v;
      break;
    case SettingType.PATH:
      expandPath(v);
      out = v;
      break;
    case SettingType.KEYBINDING:
      if (v.trim().toLowerCase() === KEYBINDING_NONE) return KEYBINDING_NONE;
      out = validateBinding(v);
      break;
    case SettingType.LIST:
      return parseList(f.key, v);
    default:
      out = v;
  }
  fieldCheck(f.key)?.(out);
  return out;
}

/** Field.fallback of a theme slot: the value a rejected one shows, and the words that say so. */
export function themeSlotFallback(set: ThemeSet, key: string, v: string): { value: string; why: string } | undefined {
  const scheme = themeSlotScheme(key);
  if (!scheme) return undefined;
  const id = themeFallback(set, v, scheme);
  if (!id) return undefined;
  const t = set.themes.find((x) => x.id === id);
  return { value: id, why: `showing ${t?.name ?? id} (${goQuote(id)}), the theme it was copied from` };
}
