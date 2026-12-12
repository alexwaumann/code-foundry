/**
 * The plugins' manifests in the mock daemon (pluginsdk.Manifest): the hello example's own
 * plugin.json, read from plugins/examples/hello so its commands, surfaces and wake sources
 * are the real ones; the other installed plugins' and the dev folders plugin.dev and a
 * folder install can link. Also what the daemon derives from a manifest: the consent text
 * (plugin.ConsentText), the permissions in words (Permissions.Describe), whether a grant
 * covers them (Within), and a wake source's subscribe line (WakeSubscribeLine).
 */
import { readFileSync } from "node:fs";
import { HOME } from "./filesystem";
import { readManifest } from "./pluginSource";

/** pluginsdk.Permissions. */
export interface Perms {
  commands: string[];
  events: string[];
  threadStatus: boolean;
  sessionEnv: boolean;
  secrets: boolean;
  threads: boolean;
  terminals: boolean;
  api: boolean;
  notifications: boolean;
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
  permissions: Perms;
  commands: ManifestCommand[];
  surfaces: ManifestSurface[];
  wakes: ManifestWake[];
  uiVersion?: number;
  minHostVersion?: string;
}

/** A permissions object with every field (a manifest's JSON leaves the false ones out). */
export function perms(p: Partial<Perms> = {}): Perms {
  return {
    commands: [...(p.commands ?? [])],
    events: [...(p.events ?? [])],
    threadStatus: p.threadStatus ?? false,
    sessionEnv: p.sessionEnv ?? false,
    secrets: p.secrets ?? false,
    threads: p.threads ?? false,
    terminals: p.terminals ?? false,
    api: p.api ?? false,
    notifications: p.notifications ?? false,
  };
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
    permissions: perms(m.permissions),
  };
}

/** Manifest.DisplayNameOr. */
export function displayName(m: Manifest): string {
  return m.displayName || m.name;
}

/** Permissions.Normalize: the lists sorted and deduplicated. */
function normalize(p: Perms): Perms {
  const norm = (s: string[]) => [...new Set(s)].sort();
  return { ...p, commands: norm(p.commands), events: norm(p.events) };
}

/** Permissions.Describe, in its order. */
export function describePerms(p: Perms): string[] {
  const out: string[] = [];
  if (p.commands.length > 0) out.push(`run Code Foundry commands: ${p.commands.join(", ")}`);
  if (p.events.length > 0) out.push(`read events: ${p.events.join(", ")}`);
  if (p.threadStatus) out.push("raise threads to needs-attention or error");
  if (p.notifications) out.push("post notifications, whose buttons can run its commands, send text to a thread, start a thread or open a link");
  if (p.sessionEnv) out.push("add environment variables, PATH entries and directories to new Claude sessions");
  if (p.secrets) out.push("keep secrets in your Keychain (its own, under code-foundry-plugin)");
  if (p.threads) out.push("start and drive its own Claude threads");
  if (p.terminals) out.push("open its own terminals");
  if (p.api) out.push("full control of Code Foundry, including managing other plugins and deleting their secrets (it gets the daemon's endpoint and token)");
  return out;
}

/** The manager's describe: the permissions in one line, for the log. */
export function describeLine(p: Perms): string {
  const d = describePerms(normalize(p));
  return d.length === 0 ? "no permissions" : d.join("; ");
}

/** plugin.ConsentText. */
export function consentText(m: Manifest): string {
  const head = `Enable ${displayName(m)} ${m.version}? It runs ${m.exec.join(" ")} as you`;
  const d = describePerms(normalize(m.permissions));
  return d.length === 0 ? `${head} and asks for no permissions.` : `${head} and may:${d.map((x) => `\n  - ${x}`).join("")}`;
}

/** Permissions.Within: everything p asks for is in granted. */
export function within(p: Perms, granted: Perms): boolean {
  if (!p.commands.every((c) => granted.commands.includes(c))) return false;
  if (!p.events.every((e) => granted.events.includes(e))) return false;
  const flags = (x: Perms) => [x.threadStatus, x.sessionEnv, x.secrets, x.threads, x.terminals, x.api, x.notifications];
  const g = flags(granted);
  return flags(p).every((f, i) => !f || g[i]);
}

/** needsConsent: nothing granted yet, or the manifest asks for more. */
export function needsConsent(m: Manifest, granted: Perms | null): boolean {
  return granted === null || !within(m.permissions, granted);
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
      permissions: perms({ commands: ["thread.send"] }),
      commands: [{ name: "say", title: "Echo", description: "Say the text back.", args: [{ name: "text", positional: true, required: true, description: "What to say" }] }],
    });
  }
  return undefined;
}
