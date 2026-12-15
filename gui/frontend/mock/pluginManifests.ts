/**
 * The plugins' manifests in the mock daemon (pluginsdk.Manifest): the hello example's own
 * plugin.json, read from plugins/examples/hello so its commands, surfaces and wake sources
 * are the real ones; the other installed plugins' and the dev folders plugin.dev and a
 * folder install can link. Also what the daemon derives from a manifest: the consent text
 * (plugin.ConsentText) and a wake source's subscribe line (WakeSubscribeLine).
 */
import { readFileSync } from "node:fs";
import { HOME } from "./filesystem";
import { readManifest } from "./pluginSource";

/** The fields of pluginsdk.Permissions that still tell the host something; none limits a plugin. */
export interface Perms {
  capabilities?: string[];
  sessionEnv?: boolean;
}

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
  confirm?: string;
  when?: string;
}

export interface ManifestSurface {
  entry?: string;
  id: string;
  title: string;
  icon: string;
  /** Empty: thread. */
  scope?: string;
  when?: string;
  placement?: string[];
  /** The view of the app it can draw, a role of pluginsdk/view_role.go. */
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
  permissions?: Perms;
  commands: ManifestCommand[];
  surfaces: ManifestSurface[];
  wakes: ManifestWake[];
  uiVersion?: number;
  minHostVersion?: string;
}

/** A manifest with its lists filled (LoadManifest's defaults). */
export function manifest(m: Partial<Manifest> & Pick<Manifest, "name" | "version">): Manifest {
  return {
    description: "",
    exec: [`bin/${m.name}`],
    commands: [],
    surfaces: [],
    wakes: [],
    protocol: 1,
    ...m,
  };
}

/** Manifest.DisplayNameOr. */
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
  return `Enable ${displayName(m)} ${m.version}? It ${from}${what}`;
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
  return readManifest(readFileSync(url, "utf8")).m;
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
