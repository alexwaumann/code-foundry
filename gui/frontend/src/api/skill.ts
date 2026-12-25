/**
 * The Skills marketplace: Claude Code plugins and standalone skills from the marketplaces
 * Claude Code has, mapped to view models. skill.search and skill.list read them (the
 * EventService skill source carries the epoch that says when to read again); the actions
 * are the skill.* commands, which stores/skill.ts runs.
 *
 * Not to be confused with api/filesystem.ts's listSkills (the "/" commands a composer
 * offers): that lists what Claude Code would load, this what a marketplace offers.
 */
import type { SkillEvent } from "@/gen/codefoundry/v1/skill_pb";
import type { InstalledSkill, Marketplace, SkillEntry, SkillSearchResult, SkillTier } from "@/pagelib/operations";
import type { DaemonConnection } from "./endpoint";
import { read } from "./reads";

/** A Claude Code plugin the marketplace index lists, or a standalone skill directory. */
export type SkillKindView = "plugin" | "skill";

/** The marketplace's top-level folder; "" for neither (a public marketplace's plugin). */
export type SkillTierView = "enterprise" | "community" | "";

const at = (iso: string | undefined): number | null => (iso ? Date.parse(iso) : null);

/** A public marketplace's plugin has no tier of the two. */
const tierOf = (t: SkillTier): SkillTierView => (t === "public" ? "" : t);

/**
 * One id for a thing a row acts on, shared by Browse and Installed: a plugin is
 * `plugin:<name>@<marketplace>` (one name may come from two marketplaces), a skill
 * `skill:<name>` (a skill is installed under its name, one per name).
 */
export function skillItemKey(kind: SkillKindView, name: string, registry: string): string {
  return kind === "plugin" && registry ? `plugin:${name}@${registry}` : `${kind}:${name}`;
}

/**
 * The name argument the skill.* commands take for a row: a plugin's
 * `<name>@<marketplace>` (exact even when two marketplaces list the name), a skill's
 * name.
 */
export function skillCommandName(kind: SkillKindView, name: string, registry: string): string {
  return kind === "plugin" && registry ? `${name}@${registry}` : name;
}

// ---------------------------------------------------------------------------------------
// Browse

/** How a Browse entry stands to what is installed of it. */
export type EntryStateView = "not-installed" | "enabled" | "disabled";

/** A plugin or skill a marketplace offers, with what is installed of it. */
export interface SkillEntryView {
  /** skillItemKey: the busy and failure maps' key, the list's React key. */
  key: string;
  kind: SkillKindView;
  tier: SkillTierView;
  name: string;
  /** One line ("" when it has none). */
  description: string;
  /** Who it is by ("" when unknown). */
  by: string;
  /** A plugin's index version; a skill's YYYYMMDD of its last commit ("" without history). */
  version: string;
  /** The last commit touching it; null without history. */
  lastUpdatedMs: number | null;
  /** The marketplace's name. */
  registry: string;
  /** Its directory in the marketplace ("" for a plugin from another repository). */
  path: string;
  keywords: string[];
  /** A plugin's skill names, sorted ("N skills ▸"). */
  skills: string[];
  /** A skill's setup script, repo-relative ("" for none). */
  setupScript: string;
  state: EntryStateView;
  /** The installed version ("" when not installed). */
  installedVersion: string;
  /** "Update to X": the version an update brings ("" for none). */
  updateVersion: string;
}

export function toSkillEntry(e: SkillEntry): SkillEntryView {
  return {
    key: skillItemKey(e.kind, e.name, e.registry),
    kind: e.kind,
    tier: tierOf(e.tier),
    name: e.name,
    description: e.description ?? "",
    by: e.by ?? "",
    version: e.version ?? "",
    lastUpdatedMs: at(e.updatedAt),
    registry: e.registry,
    path: e.path ?? "",
    keywords: e.keywords,
    skills: e.skills,
    setupScript: e.setupScript ?? "",
    state: e.state,
    installedVersion: e.installedVersion ?? "",
    updateVersion: e.updateVersion ?? "",
  };
}

/** A Browse search: words, and the chips (tier, kind; "" for any). */
export interface SkillQuery {
  text: string;
  tier: SkillTierView;
  kind: SkillKindView | "";
}

export const EMPTY_SKILL_QUERY: SkillQuery = { text: "", tier: "", kind: "" };

/** One page of hits, best first, or the pages so far. */
export interface SkillSearchView {
  entries: SkillEntryView[];
  /** How many matched altogether. */
  total: number;
  /** What the page after these starts after; null on the last page. */
  next: string | null;
}

/**
 * skill.search: at most `limit` hits (the daemon caps a page at 500) after the page whose next
 * is `after`. A page whose last entry moved since (the marketplaces were read again) is the
 * error changed: start again.
 */
export async function searchSkills(q: SkillQuery, limit: number, after: string | null, signal?: AbortSignal, conn?: DaemonConnection): Promise<SkillSearchView> {
  const res = await read(
    "skill.search",
    { query: q.text || undefined, tier: q.tier || undefined, kind: q.kind || undefined, limit, after: after ?? undefined },
    { conn, signal, select: ["items", "total", "next"] },
  );
  return { entries: res.items.map(toSkillEntry), total: res.total, next: res.next ?? null };
}

// ---------------------------------------------------------------------------------------
// Installed

/**
 * Where an installed row stands: from a marketplace (a plugin, or a skill Code Foundry
 * installed); local (a skill directory Code Foundry did not install: only Remove); or
 * missing (a skill Code Foundry installed whose directory is gone: Update reinstalls it,
 * Uninstall forgets it).
 */
export type InstalledStateView = "installed" | "local" | "missing";

/** A newer version in the marketplace. */
export interface SkillOfferView {
  version: string;
  lastUpdatedMs: number | null;
  commitSha: string;
}

/** A plugin or skill on this Mac. */
export interface InstalledSkillView {
  /** skillItemKey (a Browse entry of the same thing has the same key). */
  key: string;
  kind: SkillKindView;
  name: string;
  /** name@marketplace for a plugin, the name for a skill. */
  id: string;
  /** The marketplace it came from ("" for a local skill: "Local"). */
  registry: string;
  path: string;
  tier: SkillTierView;
  description: string;
  by: string;
  /** A plugin's installed version, a recorded skill's YYYYMMDD ("" for a local skill). */
  version: string;
  /** A plugin's last install or update, a recorded skill's commit time. */
  lastUpdatedMs: number | null;
  enabled: boolean;
  state: InstalledStateView;
  /** Where it is on disk. */
  dir: string;
  /** A plugin's Claude Code scope (user, project, local). */
  scope: string;
  /** A plugin's skill names ("N skills" expanding to the list). */
  skills: string[];
  /** A recorded skill's setup script, relative to dir. */
  setupScript: string;
  /** "Needs setup": Run setup runs the script. */
  needsSetup: boolean;
  /** The marketplace's newer version (Update in amber), null for none. */
  update: SkillOfferView | null;
}

export function toInstalledSkill(s: InstalledSkill): InstalledSkillView {
  return {
    key: skillItemKey(s.kind, s.name, s.registry ?? ""),
    kind: s.kind,
    name: s.name,
    id: s.id,
    registry: s.registry ?? "",
    path: s.path ?? "",
    tier: tierOf(s.tier),
    description: s.description ?? "",
    by: s.by ?? "",
    version: s.version ?? "",
    lastUpdatedMs: at(s.updatedAt),
    enabled: s.enabled ?? false,
    state: s.state,
    dir: s.dir ?? "",
    scope: s.scope ?? "",
    skills: s.skills,
    setupScript: s.setupScript ?? "",
    needsSetup: s.needsSetup ?? false,
    update: s.update ? { version: s.update.version, lastUpdatedMs: at(s.update.updatedAt), commitSha: s.update.commitSha ?? "" } : null,
  };
}

export interface InstalledListView {
  /** By name, then kind. */
  installed: InstalledSkillView[];
  /** Why `claude plugin list` failed (the plugins are the last good list's). */
  pluginsError: string;
}

/** skill.list: what is installed. */
export async function listInstalledSkills(signal?: AbortSignal, conn?: DaemonConnection): Promise<InstalledListView> {
  const res = await read("skill.list", {}, { conn, signal });
  return { installed: res.items.map(toInstalledSkill), pluginsError: res.pluginsError ?? "" };
}

// ---------------------------------------------------------------------------------------
// Registries

/** One marketplace Claude Code has, as last read. */
export interface SkillRegistryView {
  name: string;
  /** owner/repo for a github source ("" otherwise). */
  repo: string;
  /** github, git, directory, ... */
  source: string;
  url: string;
  ref: string;
  /** The checkout (Claude Code's installLocation). */
  dir: string;
  /** marketplace.json's owner.name. */
  owner: string;
  plugins: number;
  skills: number;
  /** A shallow clone: dates are its last commit's until a refresh. */
  shallow: boolean;
  /** "read <relative>"; null when never read. */
  readAtMs: number | null;
  /** When a refresh last updated it (null: not since the daemon started). */
  refreshedAtMs: number | null;
  /** Why the last read or refresh failed ("" when it worked). */
  error: string;
  /** What the read skipped, a sentence each. */
  issues: string[];
}

export function toSkillRegistry(r: Marketplace): SkillRegistryView {
  return {
    name: r.name,
    repo: r.repo ?? "",
    source: r.source,
    url: r.url ?? "",
    ref: r.ref ?? "",
    dir: r.dir,
    owner: r.owner ?? "",
    plugins: r.plugins,
    skills: r.skills,
    shallow: r.shallow ?? false,
    readAtMs: at(r.readAt),
    refreshedAtMs: at(r.fetchedAt),
    error: r.error ?? "",
    issues: r.issues,
  };
}

export interface SkillRegistriesView {
  /** Empty: Claude Code has no marketplace (the empty state names expectedMarketplace). */
  registries: SkillRegistryView[];
  /** Why the marketplaces could not be listed (the registries are the last good list's). */
  error: string;
  /** The marketplace the empty state names as an example to add: ai-marketplace. */
  expectedMarketplace: string;
}

/** The marketplaces, as skill.search has them beside its hits, which are left out. */
export async function listSkillRegistries(signal?: AbortSignal, conn?: DaemonConnection): Promise<SkillRegistriesView> {
  const res: Partial<SkillSearchResult> = await read("skill.search", { limit: 1 }, { conn, signal, select: ["marketplaces", "marketplacesError", "expectedMarketplace"] });
  return { registries: (res.marketplaces ?? []).map(toSkillRegistry), error: res.marketplacesError ?? "", expectedMarketplace: res.expectedMarketplace ?? "" };
}

// ---------------------------------------------------------------------------------------
// Events

/** The EventService skill source: the daemon read again (epoch moved), so re-read. */
export interface SkillEventView {
  epoch: number;
}

export function toSkillEventView(ev: SkillEvent): SkillEventView {
  return { epoch: Number(ev.epoch) };
}
