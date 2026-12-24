/**
 * The plugins' manifests in the mock daemon (pluginsdk.Manifest): the hello example's own
 * plugin.json, read from plugins/examples/hello so its commands, surfaces and wake sources
 * are the real ones; the other installed plugins' and the dev folders plugin.dev and a
 * folder install can link. Also what the daemon derives from a manifest: the consent text
 * (plugin.ConsentText), a wake source's subscribe line (WakeSubscribeLine) and a skill's name
 * (pluginskills.SkillName).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { HOME } from "./filesystem";
import { readManifest } from "./pluginSource";

/** pluginsdk.ArgSpec of a manifest command or wake source. */
export interface ManifestArg {
  name: string;
  type?: string;
  required?: boolean;
  positional?: boolean;
  description?: string;
  default?: string;
  enum?: string[];
  context?: string;
}

export interface ManifestCommand {
  name: string;
  title: string;
  description: string;
  args?: ManifestArg[];
  /** pluginsdk.CommandRow. */
  rows?: { args: Record<string, string>; title: string; description?: string }[];
  confirm?: string;
  when?: string;
  /** The app's menus that offer it: "thread", "pr". */
  menus?: string[];
}

/** pageapi.PluginMenuCommand: a plugin command a menu offers (plugin.menu --json). */
export interface PluginMenuCommandJSON {
  name: string;
  title: string;
  confirm: boolean;
  arg: string;
  available: boolean;
  reason?: string;
}

/** pageapi.PluginMenuGroup: one plugin's commands in a menu. */
export interface PluginMenuGroupJSON {
  plugin: string;
  displayName: string;
  commands: PluginMenuCommandJSON[];
}

export interface ManifestSurface {
  entry?: string;
  id: string;
  title: string;
  icon: string;
  /** Empty: thread. */
  scope?: string;
  when?: string;
  /** The view of the app it can draw, a role of pluginsdk/unstable/hostkit/view_role.go. */
  provides?: string;
}

export interface ManifestWake {
  name: string;
  title: string;
  description?: string;
  scope?: string;
  args?: ManifestArg[];
}

export interface Manifest {
  name: string;
  displayName?: string;
  version: string;
  description: string;
  protocol?: number;
  exec: string[];
  sessionEnv?: boolean;
  background?: boolean;
  commands: ManifestCommand[];
  surfaces: ManifestSurface[];
  wakes: ManifestWake[];
  minHostVersion?: string;
  /** The package's skills folder (plugin.json skills). */
  skills?: string;
  /** What the daemon reads in that folder (pluginskills.Read): the good skills, by folder. Not in plugin.json. */
  skillList?: ManifestSkill[];
}

/** One skill of a package's skills folder: its folder and its SKILL.md's description. */
export interface ManifestSkill {
  folder: string;
  description: string;
}

/** pluginskills.SkillName: a folder named like the plugin is /<plugin>, any other /<plugin>-<folder>. */
export function skillName(plugin: string, folder: string): string {
  return folder === plugin ? plugin : `${plugin}-${folder}`;
}

/** A manifest with its lists filled (LoadManifest's defaults). */
export function manifest(m: Partial<Manifest> & Pick<Manifest, "name" | "version">): Manifest {
  return {
    description: "",
    exec: [`bin/${m.name}`],
    commands: [],
    surfaces: [],
    wakes: [],
    protocol: 2,
    ...m,
  };
}

/** The display name, else the name. */
export function displayName(m: Manifest): string {
  return m.displayName || m.name;
}

/** originWords: an origin ("<kind>:<source>") as a message says it. */
export function originWords(origin: string): string {
  const i = origin.indexOf(":");
  const kind = origin.slice(0, i);
  const src = origin.slice(i + 1);
  if (kind === "registry") return `the registry ${src}`;
  if (kind === "github") return `the releases of ${src}`;
  if (kind === "path") return `the folder ${src}`;
  if (kind === "manual") return `a package put in ${src} by hand`;
  return origin;
}

/** plugin.ConsentText. */
export function consentText(m: Manifest, origin: string): string {
  const from = origin ? `comes from ${originWords(origin)}. It ` : "";
  const what = m.exec.length === 0 ? "adds pages that can read your files and use Code Foundry for you. It runs no program of its own." : `can read your files and runs programs as you (${m.exec.join(" ")}).`;
  const n = m.skillList?.length ?? 0;
  const skills = n === 1 ? " It also teaches your agents 1 skill." : n > 1 ? ` It also teaches your agents ${String(n)} skills.` : "";
  return `Enable ${displayName(m)} ${m.version}? It ${from}${what}${skills}`;
}

const PLAIN_WORD = /^[A-Za-z0-9._/#:=@%+,-]+$/;

/** shellWord as WakeHint quotes a word: bare when it is safe, else single-quoted. */
function shellWord(s: string): string {
  return PLAIN_WORD.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`;
}

/** WakeSubscribeLine: the hint, with --arg for each required arg no context fills. */
export function wakeSubscribeLine(plugin: string, w: ManifestWake): string {
  let line = `code-foundry thread subscribe --plugin ${shellWord(`${plugin}/${w.name}`)}`;
  for (const a of w.args ?? []) if (a.required && !a.context) line += ` --arg ${a.name}=<${a.name}>`;
  return line;
}

/** The examples' own plugin.json files, each named whole (scripts/frontend-inputs.txt lists them). */
const EXAMPLE_MANIFESTS = {
  hello: "../../../plugins/examples/hello/plugin.json",
  minimal: "../../../plugins/examples/minimal/plugin.json",
};

/** An example's own plugin.json (plugins/examples/<name>). */
function exampleManifest(name: keyof typeof EXAMPLE_MANIFESTS): Manifest {
  const url = new URL(EXAMPLE_MANIFESTS[name], import.meta.url);
  // Read as the store reads a plugin.json, so the same file on the mock disk is the same manifest.
  const m = readManifest(readFileSync(url, "utf8")).m;
  if (m.skills) m.skillList = readSkills(new URL(`${m.skills}/`, url));
  return m;
}

/** The skills in a package's skills folder: each folder with a SKILL.md and its description. */
function readSkills(dir: URL): ManifestSkill[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(new URL(`${e.name}/SKILL.md`, dir)))
    .map((e) => {
      const text = readFileSync(new URL(`${e.name}/SKILL.md`, dir), "utf8");
      const desc = /^description:\s*(.*)$/m.exec(text)?.[1]?.trim().replace(/^["']|["']$/g, "") ?? "";
      return { folder: e.name, description: desc };
    });
}

/** The hello example's plugin.json. */
export function helloManifest(): Manifest {
  return exampleManifest("hello");
}

/** Where the hello example lives (its dev link's folder). */
export const HELLO_DEV_PATH = `${HOME}/src/code-foundry/plugins/examples/hello`;
/** Where the minimal example lives: plugin.dev links it with its own plugin.json. */
export const MINIMAL_DEV_PATH = `${HOME}/src/code-foundry/plugins/examples/minimal`;

/**
 * The plugin folders plugin.dev and a folder install can link, by path: the hello and
 * minimal examples and an echo plugin. Any other folder has no plugin.json.
 */
export function devFolder(path: string): Manifest | undefined {
  if (path === HELLO_DEV_PATH) return helloManifest();
  if (path === MINIMAL_DEV_PATH) return exampleManifest("minimal");
  if (path === `${HOME}/src/echo-plugin`) {
    return manifest({
      name: "echo",
      displayName: "Echo",
      version: "0.0.1",
      description: "Says back what it is told.",
      commands: [{ name: "say", title: "Echo", description: "Say the text back.", args: [{ name: "text", positional: true, required: true, description: "What to say" }] }],
    });
  }
  return undefined;
}
