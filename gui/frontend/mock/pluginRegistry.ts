/**
 * The plugin registries in the mock daemon (docs/notes/plugins-7-registry.md): the
 * fixture registry listing gh-actions and test-watcher 0.1.0 (their entries in
 * github.com/alexwaumann/code-foundry-plugins pull requests #1 and #2), the releases of
 * their repositories, and PluginService.Browse. plugins.registries is empty by default,
 * as in the daemon; the mock's settings configure the fixture registry explicitly
 * (mock/settings.ts), and clearing the setting shows Browse with no registry. An install
 * reports its steps as install_progress events a few hundred milliseconds apart, like a
 * real download; what it installs, and the rules for it, are the store's
 * (mock/pluginStore.ts).
 */
import type { MessageInitShape } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import {
  PluginIndexRelation,
  PluginInstallPhase,
  PluginUpdateNeed,
  type BrowsePluginsResponseSchema,
  type PluginEventSchema,
  type PluginHostNeedSchema,
  type PluginIndexEntrySchema,
  type PluginSchema,
} from "../src/gen/codefoundry/v1/plugin_pb";
import { manifest, type Manifest } from "./pluginManifests";
import { protocolError, type UpdateNeed } from "./pluginSource";
import { PROTOCOL } from "./pluginValidate";

type EntryInit = MessageInitShape<typeof PluginIndexEntrySchema>;
type BrowseInit = MessageInitShape<typeof BrowsePluginsResponseSchema>;
type HostNeedInit = MessageInitShape<typeof PluginHostNeedSchema>;
type PluginInit = MessageInitShape<typeof PluginSchema>;
export type PluginEventInit = MessageInitShape<typeof PluginEventSchema>;

/** The registry the fixture lists, configured in the mock's settings (not a default). */
export const FIXTURE_REGISTRY = "https://github.com/alexwaumann/code-foundry-plugins";

/**
 * A second registry, on loopback, that nothing configures by default: it lists acme-data
 * 1.3.0 (installed 1.2.0 from Acme's own registry, so Browse says where it came from and
 * offers nothing) and a test-watcher 0.2.0 that the fixture registry shadows when it comes
 * first (docs/notes/plugins-browse-offer.md).
 */
export const LOOPBACK_REGISTRY = "http://127.0.0.1:8765/index.json";

/** Acme's own registry, which the mock does not configure: acme-data and the fillers came from it. */
export const ACME_REGISTRY = "https://plugins.acme.dev/index.json";

/** The plugins.registries value as the daemon reads it: URLs separated by commas or spaces. */
export function parseRegistries(v: string): string[] {
  if (v.trim().toLowerCase() === "none") return [];
  return [...new Set(v.split(/[\s,]+/).filter(Boolean).map((u) => u.replace(/\/+$/, "")))];
}

/** A registry entry: the package's manifest, its repository and the registry listing it. */
export interface Entry {
  manifest: Manifest;
  repo: string;
  registry: string;
}

/** An installed plugin as the registry half sees it: its version, dev link, and where `plugin install` got it. */
export interface InstalledInfo {
  version: string;
  dev: boolean;
  install?: { kind: string; source: string } | undefined;
}

export interface RegistryDeps {
  /** The plugins.registries setting's value. */
  registries: () => string;
  installed: (name: string) => InstalledInfo | null;
  /** The installed plugin as PluginService.List has it (Browse's installed). */
  plugin: (name: string) => PluginInit | undefined;
  publish: (ev: PluginEventInit) => void;
  /** The registries changed: publish every plugin again, as the daemon does for those whose offer changed. */
  republish: () => void;
  /** This Code Foundry's version ("v0.1.0", the mock updater's). */
  hostVersion: () => string;
}

function entry(m: Partial<Manifest> & Pick<Manifest, "name" | "version">, repo: string, registry: string): Entry {
  return { manifest: manifest(m), repo, registry };
}

function seedEntries(): Entry[] {
  return [
    entry(
      {
        name: "gh-actions",
        displayName: "GitHub Actions",
        version: "0.1.0",
        description: "GitHub Actions runs, jobs and failed-step logs for the selected thread's pull request: rerun, cancel, send a failure to Claude, and a thread flag when a run fails.",
      },
      "alexwaumann/code-foundry-plugin-gh-actions",
      FIXTURE_REGISTRY,
    ),
    entry(
      {
        name: "test-watcher",
        displayName: "Test Watcher",
        version: "0.1.0",
        description: "Runs the project's tests in a thread's worktree whenever files change, shows failures and output in a tab beside the thread, tells the thread while tests fail, and sends failures to Claude.",
        surfaces: [{ id: "runs", title: "Test runs", icon: "flask-conical", scope: "global" }],
        wakes: [{ name: "tests-finished", title: "Tests finished" }],
      },
      "alexwaumann/code-foundry-plugin-test-watcher",
      FIXTURE_REGISTRY,
    ),
    entry(
      {
        name: "linear-triage",
        displayName: "Linear Triage",
        version: "0.3.0",
        description: "Files a Linear issue from a failing thread, with the failure and the branch.",
      },
      "alexwaumann/code-foundry-plugin-linear-triage",
      FIXTURE_REGISTRY,
    ),
    entry(
      { name: "linear-board", displayName: "Linear Board", version: "0.1.2", description: "Shows your Linear cycle in a tab." },
      "alexwaumann/code-foundry-plugin-linear-board",
      FIXTURE_REGISTRY,
    ),
    // Installed 1.2.0 from here (mock/pluginStore.ts); 1.4.0 needs a newer Code Foundry than the mock's, so it is held.
    entry(
      { name: "linear-sync", displayName: "Linear Sync", version: "1.4.0", minHostVersion: "0.31.0", description: "Mirrors a thread's linked issues and posts when a pull request merges." },
      "alexwaumann/code-foundry-plugin-linear-sync",
      FIXTURE_REGISTRY,
    ),
    // Needs a newer Code Foundry than the mock's: Browse says so instead of Install.
    entry(
      {
        name: "deploy-board",
        displayName: "Deploy Board",
        version: "1.0.0",
        minHostVersion: "0.31.0",
        description: "Watch deploys from a pane: each environment, what is on it and who shipped it.",
      },
      "alexwaumann/code-foundry-plugin-deploy-board",
      FIXTURE_REGISTRY,
    ),
    entry(
      { name: "deps-radar", displayName: "Deps Radar", version: "1.1.0", description: "Flags a branch that adds a dependency with a known advisory." },
      "alexwaumann/code-foundry-plugin-deps-radar",
      FIXTURE_REGISTRY,
    ),
  ];
}

function loopbackEntries(): Entry[] {
  return [
    entry(
      {
        name: "acme-data",
        displayName: "Acme Data",
        version: "1.3.0",
        description: "Signs you in to Acme's data warehouse and gives new threads a read-only token.",
        sessionEnv: true,
        surfaces: [{ id: "access", title: "Data access", icon: "database", scope: "global" }],
      },
      "acme-corp/code-foundry-plugin-acme-data",
      LOOPBACK_REGISTRY,
    ),
    entry(
      {
        name: "test-watcher",
        displayName: "Test Watcher",
        version: "0.2.0",
        description: "A fork of the test watcher.",
        surfaces: [{ id: "runs", title: "Test runs", icon: "flask-conical", scope: "global" }],
      },
      "someone/code-foundry-plugin-test-watcher",
      LOOPBACK_REGISTRY,
    ),
  ];
}

/** How an entry stands to the installed plugin of its name: the daemon's plugin.Relation (internal/store/plugin/updates.go). */
type Relation = "not_installed" | "installed" | "update" | "dev" | "other_source";

const relations: Record<Relation, PluginIndexRelation> = {
  not_installed: PluginIndexRelation.NOT_INSTALLED,
  installed: PluginIndexRelation.INSTALLED,
  update: PluginIndexRelation.UPDATE,
  dev: PluginIndexRelation.DEV,
  other_source: PluginIndexRelation.OTHER_SOURCE,
};

/** The daemon's sameSource: the registry it was installed from, or for a release an entry of that repository. */
function sameSource(inst: InstalledInfo, e: Entry): boolean {
  if (inst.install?.kind === "registry") return inst.install.source === e.registry;
  if (inst.install?.kind === "github") return e.repo !== "" && inst.install.source.toLowerCase() === e.repo.toLowerCase();
  return false;
}

function relate(inst: InstalledInfo | null, e: Entry): Relation {
  if (!inst) return "not_installed";
  if (inst.dev) return "dev";
  if (!sameSource(inst, e)) return "other_source";
  return newer(e.manifest.version, inst.version) ? "update" : "installed";
}

/** The daemon's SourceLabel: where an installed plugin came from, in a few words. */
export function sourceLabel(inst: { dev: boolean; devPath?: string; install?: { kind: string; source: string } | undefined }): string {
  if (inst.dev) return inst.devPath ?? "";
  if (!inst.install) return "the plugins folder";
  if (inst.install.kind === "registry") return inst.install.source.replace(/^https?:\/\//, "").replace(/^github\.com\//, "");
  return inst.install.source;
}

/** registry.Newer: a > b by major.minor.patch (the fixtures have no pre-releases). */
export function newer(a: string, b: string): boolean {
  const pa = a.replace(/^v/, "").split(".").map(Number);
  const pb = b.replace(/^v/, "").split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

const STEP_MS = 250;

const isEnded = (p: PluginInstallPhase) => p === PluginInstallPhase.DONE || p === PluginInstallPhase.FAILED;

export class MockRegistry {
  private entries: Entry[] = seedEntries();
  private fetchedAt = new Date(Date.now() - 12 * 60_000);
  /** RegistryChanged's epoch and the registries it was last published for. */
  private epoch = 0;
  private seen = "";

  constructor(private readonly deps: RegistryDeps) {}

  /** Every install at its last step, the one that moved last first (Manager.Installs). */
  installs: { ref: string; name: string; version: string; phase: PluginInstallPhase; message: string; bytes: number; at: Date }[] = [];

  reset(): void {
    this.installs = [];
    this.entries = seedEntries();
    this.seen = this.configured().join(" ");
    this.fetchedAt = new Date(Date.now() - 12 * 60_000);
  }

  /** Settings changed: like the daemon, a new set of registries makes clients showing Browse read it again. */
  settingsChanged(): void {
    const now = this.configured().join(" ");
    if (now === this.seen) return;
    this.seen = now;
    this.epoch++;
    this.deps.publish({ event: { case: "registryEpoch", value: BigInt(this.epoch) } });
    this.deps.republish();
  }

  /** The configured registries (none by default). */
  configured(): string[] {
    return parseRegistries(this.deps.registries());
  }

  /** A registry's own list (the fixture's, the loopback one's; any other lists none). */
  private listOf(url: string): Entry[] {
    if (url === FIXTURE_REGISTRY) return this.entries;
    if (url === LOOPBACK_REGISTRY) return loopbackEntries();
    return [];
  }

  /** What the configured registries list merged by name, the first registry listing a name winning (sorted by name, as the daemon's). */
  listed(): Entry[] {
    const out = new Map<string, Entry>();
    for (const url of this.configured()) for (const e of this.listOf(url)) if (!out.has(e.manifest.name)) out.set(e.manifest.name, e);
    return [...out.values()].sort((a, b) => a.manifest.name.localeCompare(b.manifest.name));
  }

  /** A later registry's duplicates of names an earlier one lists, as the daemon words them. */
  private issues(url: string): string[] {
    const regs = this.configured();
    const before = regs.slice(0, regs.indexOf(url));
    return this.listOf(url).flatMap((e) => {
      const first = before.find((u) => this.listOf(u).some((x) => x.manifest.name === e.manifest.name));
      return first ? [`${e.manifest.name}: already listed by ${first}, which comes first`] : [];
    });
  }

  /** resolve for a registry name: the entry the registries list, refused as the daemon refuses. */
  lookup(name: string): Entry {
    const regs = this.configured();
    const e = this.listed().find((x) => x.manifest.name === name);
    if (!e && regs.length === 0)
      throw new ConnectError(`not found: no plugin registry is configured to look up "${name}" in (settings plugins.registries); a release installs as <owner>/<repo>, a folder by its path`, Code.NotFound);
    if (!e) throw new ConnectError(`not found: no plugin "${name}" in the registries (${regs.join(", ")})`, Code.NotFound);
    return e;
  }

  /**
   * ResolveRelease: a release of a repository the fixtures know (any registry's entry of it),
   * the one tagged `tag` (vX.Y.Z; an older version is the entry's package at that version),
   * else the latest.
   */
  release(repo: string, tag: string): Entry {
    const known = [...seedEntries(), ...loopbackEntries()].filter((e) => e.repo.toLowerCase() === repo.toLowerCase());
    const latest = known.reduce<Entry | undefined>((best, e) => (!best || newer(e.manifest.version, best.manifest.version) ? e : best), undefined);
    if (!latest) throw new ConnectError(`not found: ${repo} has no ${tag ? `release ${tag}` : "published release"} (or no access with your gh login)`, Code.NotFound);
    const version = tag.replace(/^v/, "");
    if (!version || version === latest.manifest.version) return latest;
    if (newer(version, latest.manifest.version)) throw new ConnectError(`not found: ${repo} has no release ${tag} (or no access with your gh login)`, Code.NotFound);
    return { ...latest, manifest: { ...latest.manifest, version } };
  }

  /** This Code Foundry's version without its v. */
  host(): string {
    return this.deps.hostVersion().replace(/^v/, "");
  }

  /** Why this Code Foundry cannot run e (update.AtLeast, the fixtures being releases); undefined when it can. */
  needsHost(e: Entry): HostNeedInit | undefined {
    const min = e.manifest.minHostVersion;
    if (!min || !newer(min, this.host())) return undefined;
    return { version: e.manifest.version, minHostVersion: min, hostVersion: this.host() };
  }

  /** entryCompatible's error: why this Code Foundry does not install e, "" when it does. */
  refusal(e: Entry): string {
    const name = e.manifest.displayName || e.manifest.name, protocol = e.manifest.protocol || PROTOCOL;
    const host = this.needsHost(e);
    if (host && protocol >= PROTOCOL) return `${name} ${e.manifest.version} needs Code Foundry ${host.minHostVersion ?? ""} or newer; this is ${this.host()}`;
    return protocol === PROTOCOL ? "" : protocolError(name, e.manifest.version, protocol).err;
  }

  /**
   * entryCompatible: what has to be updated before this Code Foundry runs e, undefined when
   * nothing. An entry that names no protocol is taken to be made for this one.
   */
  needsUpdate(e: Entry): UpdateNeed | undefined {
    const protocol = e.manifest.protocol || PROTOCOL;
    if (this.needsHost(e) && protocol >= PROTOCOL) return "app";
    if (protocol !== PROTOCOL) return protocol > PROTOCOL ? "app" : "plugin";
    return undefined;
  }

  /**
   * The update fields of a Plugin message: an offer only from the source it was installed from (the daemon's offerFor),
   * held when it needs a newer Code Foundry, and none when it was made for an older one.
   */
  offer(name: string): { updateAvailable?: boolean; updateVersion?: string; updateRegistry?: string; heldUpdate?: HostNeedInit } {
    const e = this.listed().find((x) => x.manifest.name === name);
    if (!e || relate(this.deps.installed(name), e) !== "update") return {};
    const needs = this.needsUpdate(e);
    if (needs === "plugin") return {};
    if (needs === "app") return { heldUpdate: this.needsHost(e) ?? { version: e.manifest.version, minHostVersion: "", hostVersion: this.host() } };
    return { updateAvailable: true, updateVersion: e.manifest.version, updateRegistry: e.registry };
  }

  /** CheckUpdates' entries of another source with a newer version than the installed one. */
  otherSources(): { entry: Entry; installed: InstalledInfo }[] {
    return this.listed().flatMap((e) => {
      const inst = this.deps.installed(e.manifest.name);
      return inst && relate(inst, e) === "other_source" && inst.version !== "" && newer(e.manifest.version, inst.version) ? [{ entry: e, installed: inst }] : [];
    });
  }

  browse(refresh: boolean): BrowseInit {
    if (refresh) this.fetchedAt = new Date();
    const entries: EntryInit[] = this.listed().map((e) => {
      const m = e.manifest;
      const inst = this.deps.installed(m.name);
      const needs = this.needsUpdate(e);
      const needsHost = needs === "app" ? (this.needsHost(e) ?? { version: m.version, minHostVersion: "", hostVersion: this.host() }) : undefined;
      const plugin = inst ? this.deps.plugin(m.name) : undefined;
      return {
        name: m.name,
        displayName: m.displayName ?? "",
        description: m.description,
        repo: e.repo,
        version: m.version,
        protocol: m.protocol ?? 0,
        artifacts: ["darwin/arm64", "darwin/amd64"].map((platform) => ({
          platform,
          url: artifactUrl(e, platform),
          sha256: "0".repeat(64),
        })),
        registry: e.registry,
        available: true,
        ...(plugin ? { installed: plugin } : {}),
        relation: relations[relate(inst, e)],
        updateAvailable: relate(inst, e) === "update" && !needs,
        installedFrom: inst && relate(inst, e) === "other_source" ? sourceLabel(inst) : "",
        minHostVersion: m.minHostVersion ?? "",
        ...(needsHost ? { needsHost } : {}),
        needsUpdate: needs === "plugin" ? PluginUpdateNeed.PLUGIN : needs === "app" ? PluginUpdateNeed.APP : PluginUpdateNeed.UNSPECIFIED,
      };
    });
    return {
      entries,
      platform: "darwin/arm64",
      registries: this.configured().map((url) => ({
        url,
        fetchedAt: timestampFromDate(this.fetchedAt),
        cached: !refresh,
        error: "",
        plugins: this.listOf(url).length,
        issues: this.issues(url),
      })),
    };
  }

  progress(ref: string, name: string, version: string, phase: PluginInstallPhase, message: string, bytes = 0): void {
    // As the store's installState.keep: those that ended make room for later ones.
    let ended = 0;
    this.installs = [{ ref, name, version, phase, message, bytes, at: new Date() }, ...this.installs.filter((i) => i.ref !== ref || isEnded(i.phase))]
      .filter((i) => !isEnded(i.phase) || ++ended <= 20);
    this.deps.publish({ event: { case: "installProgress", value: { ref, name, version, phase, message, bytes: BigInt(bytes) } } });
  }

  /** The download's steps, STEP_MS apart, up to installing into the plugins folder. */
  async download(ref: string, e: Entry, link: string): Promise<void> {
    const wait = () => new Promise((r) => setTimeout(r, STEP_MS));
    const { name, version } = e.manifest;
    const url = artifactUrl(e, "darwin/arm64");
    this.progress(ref, name, version, PluginInstallPhase.DOWNLOADING, `downloading ${url}`);
    await wait();
    this.progress(ref, name, version, PluginInstallPhase.DOWNLOADING, `downloading ${url}`, 2_621_440);
    await wait();
    this.progress(ref, name, version, PluginInstallPhase.VERIFYING, "checking the SHA-256");
    await wait();
    this.progress(ref, name, version, PluginInstallPhase.EXTRACTING, "unpacking");
    await wait();
    this.progress(ref, name, version, PluginInstallPhase.INSTALLING, `installing into ${link}`);
    await wait();
  }
}

function artifactUrl(e: Entry, platform: string): string {
  const { name, version } = e.manifest;
  return `https://github.com/${e.repo}/releases/download/v${version}/${name}-${version}-${platform.replace("/", "-")}.tar.gz`;
}
