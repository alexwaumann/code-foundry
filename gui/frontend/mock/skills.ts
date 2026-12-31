/**
 * The Skills marketplace in the mock daemon: one marketplace Claude Code "has",
 * ai-marketplace (acme/ai-marketplace), with three enterprise plugins and about forty
 * standalone skills in both tiers; what is installed of them and a local skill;
 * skill.search, skill.list and the skill.* commands, each taking a few
 * 250 ms steps and publishing a new epoch like the daemon's re-read.
 *
 * Installed at start: secure-coding (plugin, enabled, up to date), enterprise-data (plugin,
 * 1.3.2 installed: Update to 1.4.0), pr-review (enabled), sql-helper (disabled),
 * jira-sync (needs setup), incident-postmortem and terraform-review (updates), load-test
 * (missing), the local skill my-notes, and a dozen more up to date for a long list.
 *
 * Controls (POST /__mock/skills?…, mock/server.ts): fail=skill.install&error=… (that
 * command fails with the message until cleared with an empty error; fail=skill.search fails
 * the fetch of --fresh), registries=none|default
 * (Claude Code without the marketplace), listError=… (`marketplace list` failed: the
 * registries' error), pluginsError=…, epoch=1 (a read, as the hourly refresh makes).
 * GET /__mock/skills: { calls, epoch, installed }.
 */
import type { MessageInitShape } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError } from "@connectrpc/connect";
import type { UiContext } from "../src/gen/codefoundry/v1/command_pb";
import type { CheckoutSkill, SkillListResult, SkillSearchResult } from "../src/pagelib/operations";
import { cursor } from "./gitCompare";
import {
  InstalledSkillState,
  SkillEntryState,
  SkillKind,
  SkillTier,
  type InstalledSkillSchema,
  type InstalledSkillsSchema,
  type SkillRegistriesSchema,
  type SkillQuery,
  type SkillSearchSchema,
  type SkillEntrySchema,
  type SkillEventSchema,
} from "../src/gen/codefoundry/v1/skill_pb";
import { type CommandEntry, verb } from "./command";
import { CommandError } from "./errors";
import { confirmDigest } from "./invoke";
import { offersArg } from "./pluginAsks";
import { DENY_LABEL, shown, tildePath, type MockAsk } from "./requests";
import type { InvokeOut } from "./gitops";
import { table } from "./tabwriter";
import type { World } from "./world";
import { othersAsked } from "./othersAsked";

type EntryInit = MessageInitShape<typeof SkillEntrySchema>;
type InstalledInit = MessageInitShape<typeof InstalledSkillSchema>;
export type SkillEventInit = MessageInitShape<typeof SkillEventSchema>;

export const SKILL_MARKETPLACE = "ai-marketplace";
export const SKILL_MARKETPLACE_REPO = "acme/ai-marketplace";
const CHECKOUT = `/Users/dev/.claude/plugins/marketplaces/${SKILL_MARKETPLACE}`;
const SKILLS_DIR = "/Users/dev/.claude/skills";
const DISABLED_DIR = "/Users/dev/.code-foundry/skills/disabled";
const PLUGIN_CACHE = `/Users/dev/.claude/plugins/cache/${SKILL_MARKETPLACE}`;
const STEP_MS = 250;
/** The daemon's RestartWarning. */

type Kind = "plugin" | "skill";
type Tier = "enterprise" | "community";

interface Entry {
  kind: Kind;
  tier: Tier;
  name: string;
  description: string;
  by: string;
  /** A plugin's index version; a skill's YYYYMMDD of lastUpdated. */
  version: string;
  declaredVersion: string;
  lastUpdated: Date;
  path: string;
  keywords: string[];
  skills: string[];
  /** Repo-relative. */
  setupScript: string;
}

const day = (s: string) => new Date(`${s}T10:00:00Z`);
const ymd = (d: Date) => d.toISOString().slice(0, 10).replaceAll("-", "");

function plugin(name: string, by: string, version: string, date: string, description: string, keywords: string[], skills: string[]): Entry {
  return { kind: "plugin", tier: "enterprise", name, description, by, version, declaredVersion: "", lastUpdated: day(date), path: `enterprise/acme-marketplace/${name}`, keywords, skills: [...skills].sort(), setupScript: "" };
}

/** A skill under <tier>/skills/[<group>/]<name>; setup is install.sh, setup.sh or scripts/… at its root. */
function skill(tier: Tier, group: string, name: string, by: string, date: string, description: string, keywords: string[], setup = "", declared = ""): Entry {
  const path = `${tier}/skills/${group ? `${group}/` : ""}${name}`;
  const d = day(date);
  return { kind: "skill", tier, name, description, by, version: ymd(d), declaredVersion: declared, lastUpdated: d, path, keywords, skills: [], setupScript: setup ? `${path}/${setup}` : "" };
}

function seedEntries(): Entry[] {
  return [
    plugin("enterprise-data", "Data Platform", "1.4.0", "2026-10-14", "Query the data warehouse, browse the catalog and trace a column's lineage from Claude Code.", ["sql", "warehouse", "data"], ["catalog", "query-warehouse", "lineage", "data-quality"]),
    plugin("secure-coding", "AppSec Guild", "2.1.0", "2026-09-30", "Threat modelling, secret scanning and dependency review that follow the company's secure coding standard.", ["security", "appsec"], ["threat-model", "secrets-scan", "dependency-review"]),
    plugin("release-train", "Release Engineering", "0.9.3", "2026-10-08", "Cut releases on the train: changelog, release notes, version bumps, the deploy checklist and a rollback plan.", ["release", "deploy"], ["changelog", "release-notes", "version-bump", "deploy-checklist", "rollback-plan"]),

    skill("enterprise", "", "pr-review", "Code Quality Guild", "2026-09-12", "Review a pull request against the team's checklist: tests, naming, error handling and the change's blast radius.", ["review", "pull request"], "", "2.1.0"),
    skill("enterprise", "data", "sql-helper", "Jane Doe", "2026-08-21", "Write and explain SQL for the warehouse, with the house style for CTEs and joins.", ["sql", "postgres"], "scripts/setup.sh"),
    skill("enterprise", "data", "dbt-model", "Data Platform", "2026-09-03", "Scaffold a dbt model with tests, docs and the right materialisation for its size.", ["dbt", "sql", "analytics"]),
    skill("enterprise", "data", "airflow-dag", "Data Platform", "2026-07-29", "Write an Airflow DAG that follows the scheduling, retry and alerting conventions.", ["airflow", "pipelines"]),
    skill("enterprise", "data", "pii-redactor", "Privacy Office", "2026-10-02", "Find personal data in logs, fixtures and test data and replace it with safe synthetic values.", ["privacy", "pii", "gdpr"]),
    skill("enterprise", "", "jira-sync", "Delivery Tools", "2026-10-11", "Keep Jira tickets in step with branches and pull requests: link, transition and comment.", ["jira", "tickets"], "install.sh", "1.2.0"),
    skill("enterprise", "", "incident-postmortem", "SRE", "2026-10-16", "Draft a blameless postmortem from the incident channel, the timeline and the graphs.", ["incident", "sre", "postmortem"]),
    skill("enterprise", "", "oncall-runbook", "SRE", "2026-09-25", "Turn an alert into a runbook entry with the checks, dashboards and escalation path.", ["oncall", "runbook", "sre"]),
    skill("enterprise", "", "terraform-review", "Cloud Platform", "2026-09-18", "Review a Terraform plan for drift, blast radius, tagging and cost before it is applied.", ["terraform", "iac", "review"], "setup.sh"),
    skill("enterprise", "", "k8s-manifest", "Cloud Platform", "2026-08-30", "Write Kubernetes manifests with resource limits, probes and the platform's labels.", ["kubernetes", "k8s", "yaml"]),
    skill("enterprise", "", "api-design", "Architecture Board", "2026-07-15", "Design a REST or gRPC API that follows the API guidelines: naming, pagination, errors and versioning.", ["api", "grpc", "rest"], "", "3.0.1"),
    skill("enterprise", "", "adr-writer", "Architecture Board", "2026-06-24", "Write an architecture decision record: context, options considered, decision and consequences.", ["adr", "architecture", "docs"]),
    skill("enterprise", "", "feature-flags", "Delivery Tools", "2026-09-09", "Add, roll out and clean up feature flags with the flag service's SDK.", ["flags", "rollout"]),
    skill("enterprise", "", "observability", "SRE", "2026-08-12", "Add structured logs, metrics and traces that land in the right dashboards.", ["logging", "metrics", "tracing"]),
    skill("enterprise", "", "accessibility-audit", "Design Systems", "2026-09-27", "Audit a screen against WCAG 2.2 AA and the design system's accessibility rules.", ["a11y", "wcag", "frontend"]),
    skill("enterprise", "", "design-tokens", "Design Systems", "2026-10-05", "Use the design system's tokens for colour, type and spacing instead of raw values.", ["design", "tokens", "css"]),
    skill("enterprise", "", "mobile-release", "Mobile Platform", "2026-08-05", "Prepare an iOS and Android release: build numbers, store notes and the phased rollout.", ["ios", "android", "release"], "scripts/install.sh"),
    skill("enterprise", "", "cost-review", "FinOps", "2026-07-21", "Estimate what a change costs to run and suggest cheaper instance types and storage classes.", ["cost", "cloud", "finops"]),
    skill("enterprise", "", "vendor-risk", "Third Party Risk", "2026-06-30", "Fill in the vendor risk questionnaire for a new library or SaaS from its docs.", ["compliance", "vendor"]),
    skill("enterprise", "", "test-plan", "Quality Engineering", "2026-09-21", "Write a test plan for a feature: risks, cases, data and what is automated.", ["testing", "qa"]),
    skill("enterprise", "", "load-test", "Quality Engineering", "2026-08-18", "Write a k6 load test with the platform's thresholds and run it against staging.", ["k6", "performance", "testing"], "install.sh"),
    skill("enterprise", "", "golden-path", "Developer Experience", "2026-10-13", "Start a new service on the golden path: template, pipeline, ownership and catalog entry.", ["scaffold", "service", "platform"]),

    skill("community", "", "haiku-writer", "", "2026-05-02", "Write commit messages as haiku. Five, seven, five.", ["fun", "git"]),
    skill("community", "", "regex-explainer", "Sam Patel", "2026-08-09", "Explain a regular expression piece by piece and suggest a clearer one.", ["regex"]),
    skill("community", "", "mermaid-diagrams", "Priya Raman", "2026-09-14", "Draw sequence, flow and entity diagrams in Mermaid from code or a description.", ["mermaid", "diagrams", "docs"]),
    skill("community", "", "git-archaeology", "Tom Becker", "2026-07-07", "Find why a line is the way it is: blame, log and the pull requests behind it.", ["git", "history"]),
    skill("community", "", "flaky-test-hunter", "Ana Lima", "2026-10-01", "Run a test many times, find the order or timing that makes it flaky, and propose a fix.", ["testing", "flaky"], "setup.sh"),
    skill("community", "", "readme-polish", "Chris Okafor", "2026-06-11", "Tidy a README: a one-line summary, quick start, examples and links that work.", ["docs", "readme"]),
    skill("community", "", "bash-strict", "Lee Wong", "2026-08-26", "Make shell scripts strict and portable: set -euo pipefail, quoting and shellcheck clean.", ["bash", "shell"]),
    skill("community", "", "pandas-tips", "Maria Rossi", "2026-07-30", "Rewrite slow pandas code with vectorised operations and the right dtypes.", ["python", "pandas", "data"]),
    skill("community", "", "typescript-strict", "Jordan Kim", "2026-09-19", "Turn on TypeScript's strict flags one at a time and fix what each finds.", ["typescript", "types"]),
    skill("community", "", "css-grid", "Elif Demir", "2026-05-27", "Lay out a page with CSS grid and subgrid instead of nested flex boxes.", ["css", "frontend"]),
    skill("community", "", "sql-formatter", "Jane Doe", "2026-08-02", "Format SQL to the community style: upper-case keywords, one column per line.", ["sql", "style"]),
    skill("community", "", "code-golf", "", "2026-04-18", "Make a function as short as possible, then explain why you should not ship it.", ["fun"]),
    skill("community", "", "meeting-notes", "Rita Novak", "2026-09-05", "Turn a meeting transcript into decisions, owners and dates.", ["notes", "meetings"]),
    skill("community", "", "dockerfile-slim", "Ben Carter", "2026-10-09", "Shrink a Docker image with multi-stage builds, a distroless base and fewer layers.", ["docker", "containers"], "scripts/setup.sh"),
    skill("community", "", "rust-borrowck", "Ola Nordmann", "2026-06-16", "Explain a borrow checker error and the smallest change that satisfies it.", ["rust"]),
    skill("community", "", "go-errors", "Ivan Petrov", "2026-09-29", "Wrap Go errors with %w, add context once, and check them with errors.Is and errors.As.", ["go", "errors"]),
    skill("community", "", "emoji-commit", "", "2026-03-08", "Pick a gitmoji for a commit from its diff.", ["git", "fun"]),
  ];
}

/** What is installed of an entry, or a local skill. */
interface Inst {
  kind: Kind;
  name: string;
  /** "" for a local skill. */
  registry: string;
  version: string;
  lastUpdated: Date;
  enabled: boolean;
  /** A skill whose setup script exited 0 (with the script as it is now). */
  setupDone: boolean;
  /** A skill Code Foundry installed whose directory is gone. */
  missing?: boolean;
  /** A local skill's description and by (an installed one shows its entry's). */
  description?: string;
  by?: string;
}

const instKey = (kind: Kind, name: string) => `${kind}:${name}`;

function seedInstalled(): Map<string, Inst> {
  const at = (s: string) => day(s);
  const rows: Inst[] = [
    { kind: "plugin", name: "secure-coding", registry: SKILL_MARKETPLACE, version: "2.1.0", lastUpdated: at("2026-10-01"), enabled: true, setupDone: true },
    { kind: "plugin", name: "enterprise-data", registry: SKILL_MARKETPLACE, version: "1.3.2", lastUpdated: at("2026-09-02"), enabled: true, setupDone: true },
    { kind: "skill", name: "pr-review", registry: SKILL_MARKETPLACE, version: "20260912", lastUpdated: at("2026-09-12"), enabled: true, setupDone: true },
    { kind: "skill", name: "sql-helper", registry: SKILL_MARKETPLACE, version: "20260821", lastUpdated: at("2026-08-21"), enabled: false, setupDone: true },
    { kind: "skill", name: "jira-sync", registry: SKILL_MARKETPLACE, version: "20261011", lastUpdated: at("2026-10-11"), enabled: true, setupDone: false },
    { kind: "skill", name: "incident-postmortem", registry: SKILL_MARKETPLACE, version: "20260904", lastUpdated: at("2026-09-04"), enabled: true, setupDone: true },
    { kind: "skill", name: "terraform-review", registry: SKILL_MARKETPLACE, version: "20260811", lastUpdated: at("2026-08-11"), enabled: true, setupDone: true },
    { kind: "skill", name: "load-test", registry: SKILL_MARKETPLACE, version: "20260818", lastUpdated: at("2026-08-18"), enabled: true, setupDone: true, missing: true },
    { kind: "skill", name: "my-notes", registry: "", version: "", lastUpdated: new Date(0), enabled: true, setupDone: true, description: "How I like my notes: short, dated, one idea per line.", by: "" },
    // A long list, for the page's groups and scroll: up to date and enabled, then two disabled.
    ...[
      ["accessibility-audit", "2026-09-27"],
      ["adr-writer", "2026-06-24"],
      ["api-design", "2026-07-15"],
      ["bash-strict", "2026-08-26"],
      ["dbt-model", "2026-09-03"],
      ["design-tokens", "2026-10-05"],
      ["feature-flags", "2026-09-09"],
      ["git-archaeology", "2026-07-07"],
      ["golden-path", "2026-10-13"],
      ["k8s-manifest", "2026-08-30"],
      ["observability", "2026-08-12"],
      ["oncall-runbook", "2026-09-25"],
    ].map(([name = "", date = ""]): Inst => ({ kind: "skill", name, registry: SKILL_MARKETPLACE, version: date.replaceAll("-", ""), lastUpdated: at(date), enabled: true, setupDone: true })),
    { kind: "skill", name: "cost-review", registry: SKILL_MARKETPLACE, version: "20260721", lastUpdated: at("2026-07-21"), enabled: false, setupDone: true },
    { kind: "skill", name: "haiku-writer", registry: SKILL_MARKETPLACE, version: "20260502", lastUpdated: at("2026-05-02"), enabled: false, setupDone: true },
  ];
  return new Map(rows.map((r) => [instKey(r.kind, r.name), r]));
}

/** a > b by major.minor.patch (the fixture has no pre-releases). */
function newerSemver(a: string, b: string): boolean {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

const kindProto = (k: Kind) => (k === "plugin" ? SkillKind.PLUGIN : SkillKind.SKILL);
const tierProto = (t: Tier) => (t === "enterprise" ? SkillTier.ENTERPRISE : SkillTier.COMMUNITY);
const tierRank = (t: Tier) => (t === "enterprise" ? 0 : 1);

/** The daemon's marketplace.Search (internal/store/skill/marketplace/search.go). */
export function searchEntries(entries: readonly Entry[], q: { text: string; tier: Tier | ""; kind: Kind | ""; limit: number; offset?: number }): { hits: Entry[]; total: number } {
  const limit = Math.min(q.limit > 0 ? q.limit : 50, 500);
  const text = q.text.toLowerCase().split(/\s+/).filter(Boolean).join(" ");
  const words = text.split(" ").filter(Boolean);
  const has = (s: string, w: string) => s.toLowerCase().includes(w);
  const rank = (name: string) => {
    const n = name.toLowerCase();
    if (text === "") return 3;
    if (n === text) return 0;
    if (n.startsWith(text)) return 1;
    return n.includes(text) ? 2 : 3;
  };
  const cmp = (a: string | number, b: string | number) => (a < b ? -1 : a > b ? 1 : 0);
  const hits = entries
    .filter((e) => (!q.tier || e.tier === q.tier) && (!q.kind || e.kind === q.kind))
    .filter((e) => words.every((w) => has(e.name, w) || has(e.description, w) || has(e.by, w) || e.keywords.some((k) => has(k, w))))
    .map((e) => ({ e, r: rank(e.name) }))
    .sort((a, b) => cmp(a.r, b.r) || cmp(a.e.name.toLowerCase(), b.e.name.toLowerCase()) || cmp(tierRank(a.e.tier), tierRank(b.e.tier)) || cmp(a.e.kind, b.e.kind) || cmp(a.e.path, b.e.path))
    .map((h) => h.e);
  const start = Math.max(q.offset ?? 0, 0);
  return { hits: hits.slice(start, start + limit), total: hits.length };
}

/** time.Time's JSON (RFC 3339 with the fraction it has): UTC for a marketplace date, local for a read. */
function goTime(t: Date, utc = false): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const frac = t.getMilliseconds() ? `.${String(t.getMilliseconds()).padStart(3, "0").replace(/0+$/, "")}` : "";
  if (utc) return `${t.toISOString().slice(0, 19)}${frac}Z`;
  const off = -t.getTimezoneOffset();
  const zone = off === 0 ? "Z" : `${off > 0 ? "+" : "-"}${p(Math.floor(Math.abs(off) / 60))}:${p(Math.abs(off) % 60)}`;
  return `${String(t.getFullYear())}-${p(t.getMonth() + 1)}-${p(t.getDate())}T${p(t.getHours())}:${p(t.getMinutes())}:${p(t.getSeconds())}${frac}${zone}`;
}

/** skill.Installed.ID: a plugin's name@marketplace, a skill's name. */
const installedId = (i: { kind: Kind; name: string; registry: string }) => (i.kind === "plugin" && i.registry ? `${i.name}@${i.registry}` : i.name);

/** asks_skill.go entryDigest: what an install's question shows of a marketplace entry. */
const entryDigest = (e: Entry) => confirmDigest([e.kind, SKILL_MARKETPLACE, e.name, e.path, e.version, e.by].join("\0"));

/** asks_skill.go skillWhat: what a card calls an installed one. */
const askWhat = (i: { kind: Kind; name: string }) => (i.kind === "plugin" ? `Claude Code plugin ${i.name}` : `skill ${i.name}`);

/** asks_skill.go skillLoads: what Claude Code does with one of kind once it is there. */
const loads = (kind: Kind, it: string) =>
  ` Claude Code loads ${it} in every new session, in Code Foundry and outside it${kind === "plugin" ? ", and its hooks and MCP servers run programs as you there" : ""}.`;

/** SkillEntryView: a marketplace entry with what is installed of it. */
interface EntryView {
  kind: Kind;
  tier?: Tier;
  name: string;
  description?: string;
  by?: string;
  version?: string;
  installed?: string;
  update?: string;
  skills?: string[];
  [key: string]: unknown;
}

/** SkillSearchView: what skill.search's text shows. */
interface BrowseView {
  total: number;
  next?: string;
  entries: EntryView[];
  registries: RegistryView[];
  error?: string;
  refreshError?: string;
}

/** SkillRegistryView: a marketplace. */
interface RegistryView {
  name: string;
  repo?: string;
  source?: string;
  dir: string;
  owner?: string;
  plugins: number;
  skills: number;
  shallow?: boolean;
  readAt?: string;
  error?: string;
  issues?: string[];
}

const NO_MARKETPLACE = `Claude Code has no plugin marketplace; add your organization's with: claude plugin marketplace add <owner>/<repo> (for example the ${SKILL_MARKETPLACE} repository)`;

const plural = (n: number, word: string) => (n === 1 ? `1 ${word}` : `${String(n)} ${word}s`);

function truncateRunes(s: string, max: number): string {
  const r = Array.from(s);
  return r.length <= max ? s : `${r.slice(0, max - 1).join("").trim()}…`;
}

/** formatSkillSearch: the hits as a table, the paging line, a failed refresh, the marketplaces. */
function formatSkillSearch(v: BrowseView): string {
  if (v.registries.length === 0) return v.error ? `${NO_MARKETPLACE}\nerror: ${v.error}` : NO_MARKETPLACE;
  let out: string;
  if (v.entries.length === 0) out = "nothing matches\n";
  else {
    const rows = [["NAME", "KIND", "TIER", "VERSION", "INSTALLED", "BY", "DESCRIPTION"]];
    for (const e of v.entries) {
      const inst = (e.installed || "-") + (e.update ? " (update)" : "");
      const kind = e.kind + (e.skills?.length ? ` (${plural(e.skills.length, "skill")})` : "");
      rows.push([e.name, kind, e.tier || "-", e.version || "-", inst, e.by || "-", truncateRunes(e.description ?? "", 60)]);
    }
    out = `${table(rows)
      .split("\n")
      .map((l) => l.trimEnd())
      .join("\n")}\n`;
    if (v.next) out += `${String(v.entries.length)} of ${String(v.total)} shown (more: --after ${v.next})\n`;
  }
  if (v.refreshError) out += `refresh failed: ${v.refreshError}\n`;
  out += formatRegistries(v.registries, v.error ?? "");
  return out.replace(/\n+$/, "");
}

/** formatRegistries: one line per marketplace with its errors and issues. */
function formatRegistries(registries: RegistryView[], error: string): string {
  if (registries.length === 0) return NO_MARKETPLACE;
  let out = "";
  for (const r of registries) {
    out += `marketplace ${r.name}`;
    if (r.repo) out += ` (${r.repo})`;
    out += `: ${String(r.plugins)} plugin(s), ${String(r.skills)} skill(s)`;
    if (r.readAt) {
      const t = new Date(r.readAt);
      const p = (n: number) => String(n).padStart(2, "0");
      out += `, read ${String(t.getFullYear())}-${p(t.getMonth() + 1)}-${p(t.getDate())} ${p(t.getHours())}:${p(t.getMinutes())}`;
    }
    out += "\n";
    if (r.error) out += `  error: ${r.error}\n`;
    for (const is of r.issues ?? []) out += `  issue: ${is}\n`;
  }
  if (error) out += `error: ${error}\n`;
  return out.replace(/\n+$/, "");
}

/** formatInstalledSkills: skill.list's table of what is installed. */
function formatInstalledSkills(list: SkillListResult): string {
  const rows = list.items.map((s) => {
    let state: string = s.state === "installed" && !s.enabled ? "disabled" : s.state;
    if (s.needsSetup) state += " (needs setup)";
    return [s.id, s.kind, state, s.version || "-", s.update?.version ?? "-", s.registry || "-"];
  });
  let out = rows.length === 0 ? "no skills or Claude Code plugins are installed (code-foundry skill search finds some)" : table([["ID", "KIND", "STATE", "VERSION", "UPDATE", "MARKETPLACE"], ...rows]);
  if (list.pluginsError) out += `\nClaude Code's plugins could not be listed: ${list.pluginsError}`;
  return out.replace(/\n+$/, "");
}

/** formatFolderSkills: skill.list's table of the skills in .claude folders. */
function formatFolderSkills(found: CheckoutSkill[]): string {
  if (found.length === 0) return "no skills or commands in those .claude folders";
  const cut = (t: string) => (Array.from(t).length <= 60 ? t : `${Array.from(t).slice(0, 59).join("").trim()}…`);
  const rows = found.map((s) => [`/${s.name}`, s.app ? "(app)" : s.checkout ? tildePath(s.checkout) : "~", cut(s.description ?? "")]);
  return table([["NAME", "CHECKOUT", "DESCRIPTION"], ...rows]).split("\n").map((l) => l.trimEnd()).join("\n");
}

/** formatSkillUpdates: skill.update --check's table. */
function formatSkillUpdates(l: { kind: Kind; name: string; registry?: string; version?: string; update: string }[]): string {
  if (l.length === 0) return "every plugin and skill is up to date";
  const rows = [["NAME", "KIND", "INSTALLED", "AVAILABLE", "MARKETPLACE"], ...l.map((v) => [v.name, v.kind, v.version || "-", v.update, v.registry ?? ""])];
  return `${table(rows)}\ninstall with: code-foundry skill update [<name>]`;
}

export interface SkillDeps {
  publish: (ev: SkillEventInit) => void;
  /**
   * Starts skill.setup's terminal in ctx's thread or project (World: kind=setup, the
   * owner's labels, skill and title) running script in dir; null when the context has
   * no thread or project. The World reports its exit with setupExited.
   */
  startSetup: (ctx: UiContext | undefined, name: string, dir: string, script: string) => { id: string; cwd: string; labels: Record<string, string> } | null;
}

export class MockSkills {
  private entries: Entry[] = seedEntries();
  private installed = seedInstalled();
  private epoch = 1;
  private readAt = new Date(Date.now() - 12 * 60_000);
  private refreshedAt: Date | null = null;
  /** Failures by command name (POST /__mock/skills?fail=…&error=…). */
  readonly failures = new Map<string, string>();
  /** Claude Code without the marketplace (registries=none). */
  noRegistries = false;
  /** `claude plugin marketplace list` failed (the registries are the last good list's). */
  listError = "";
  pluginsError = "";
  /** The marketplace's own read error (a failed refresh). */
  private registryError = "";
  /** Commands run: "<command> <args as JSON>". */
  calls: string[] = [];

  constructor(private readonly deps: SkillDeps) {}

  reset(): void {
    this.entries = seedEntries();
    this.installed = seedInstalled();
    this.readAt = new Date(Date.now() - 12 * 60_000);
    this.refreshedAt = null;
    this.failures.clear();
    this.noRegistries = false;
    this.listError = "";
    this.pluginsError = "";
    this.registryError = "";
    this.calls = [];
    this.bump();
  }

  /** A read: the next epoch, published (the EventService skill source). */
  bump(): void {
    this.epoch++;
    this.deps.publish({ epoch: BigInt(this.epoch) });
  }

  event(): SkillEventInit {
    return { epoch: BigInt(this.epoch) };
  }

  /** The catalogue: none when Claude Code has no marketplace. */
  private catalogue(): Entry[] {
    return this.noRegistries ? [] : this.entries;
  }

  private instOf(e: Entry): Inst | undefined {
    const i = this.installed.get(instKey(e.kind, e.name));
    return i && i.registry === SKILL_MARKETPLACE ? i : undefined;
  }

  /** The newer version an installed row's entry offers ("" for none). */
  private offer(i: Inst): string {
    if (!i.registry) return "";
    const e = this.catalogue().find((x) => x.kind === i.kind && x.name === i.name);
    if (!e) return "";
    return (i.kind === "plugin" ? newerSemver(e.version, i.version) : e.version > i.version) ? e.version : "";
  }

  private entryMsg(e: Entry): EntryInit {
    const i = this.instOf(e);
    return {
      kind: kindProto(e.kind),
      tier: tierProto(e.tier),
      name: e.name,
      description: e.description,
      by: e.by,
      version: e.version,
      declaredVersion: e.declaredVersion,
      lastUpdated: timestampFromDate(e.lastUpdated),
      registry: SKILL_MARKETPLACE,
      path: e.path,
      keywords: e.keywords,
      skills: e.skills,
      setupScript: e.setupScript,
      state: !i ? SkillEntryState.NOT_INSTALLED : i.enabled ? SkillEntryState.ENABLED : SkillEntryState.DISABLED,
      installedVersion: i?.version ?? "",
      updateVersion: i ? this.offer(i) : "",
    };
  }

  /** The search of skill.search. */
  search(req: SkillQuery): MessageInitShape<typeof SkillSearchSchema> {
    let refreshError = "";
    if (req.refresh) refreshError = this.refreshNow();
    const tier = req.tier === SkillTier.ENTERPRISE ? "enterprise" : req.tier === SkillTier.COMMUNITY ? "community" : "";
    const kind = req.kind === SkillKind.PLUGIN ? "plugin" : req.kind === SkillKind.SKILL ? "skill" : "";
    const { hits, total } = searchEntries(this.catalogue(), { text: req.query, tier, kind, limit: req.limit, offset: req.offset });
    return { entries: hits.map((e) => this.entryMsg(e)), total, refreshError, epoch: BigInt(this.epoch) };
  }

  private dirOf(i: Inst): string {
    if (i.kind === "plugin") return `${PLUGIN_CACHE}/${i.name}/${i.version}`;
    return `${i.enabled ? SKILLS_DIR : DISABLED_DIR}/${i.name}`;
  }

  private installedMsg(i: Inst): InstalledInit {
    const e = i.registry ? this.entries.find((x) => x.kind === i.kind && x.name === i.name) : undefined;
    const update = this.offer(i);
    const script = e?.setupScript ? e.setupScript.slice(e.path.length + 1) : "";
    return {
      kind: kindProto(i.kind),
      name: i.name,
      id: i.kind === "plugin" ? `${i.name}@${i.registry}` : i.name,
      registry: i.registry,
      path: e?.path ?? "",
      tier: e ? tierProto(e.tier) : SkillTier.UNSPECIFIED,
      description: e?.description ?? i.description ?? "",
      by: e?.by ?? i.by ?? "",
      version: i.version,
      ...(i.registry ? { lastUpdated: timestampFromDate(i.lastUpdated) } : {}),
      enabled: i.enabled,
      state: i.missing ? InstalledSkillState.MISSING : i.registry ? InstalledSkillState.INSTALLED : InstalledSkillState.LOCAL,
      dir: this.dirOf(i),
      scope: i.kind === "plugin" ? "user" : "",
      skills: e?.skills ?? [],
      setupScript: i.kind === "skill" ? script : "",
      needsSetup: i.kind === "skill" && script !== "" && !i.setupDone,
      ...(update && e ? { update: { version: update, lastUpdated: timestampFromDate(e.lastUpdated), commitSha: "3f9c2e1a7b4d" } } : {}),
    };
  }

  /** What skill.list lists, by name then kind. */
  list(): MessageInitShape<typeof InstalledSkillsSchema> {
    const rows = [...this.installed.values()].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.kind.localeCompare(b.kind));
    return { installed: rows.map((i) => this.installedMsg(i)), pluginsError: this.pluginsError, epoch: BigInt(this.epoch) };
  }

  /** The marketplaces skill.search has. */
  registries(): MessageInitShape<typeof SkillRegistriesSchema> {
    const regs = this.noRegistries
      ? []
      : [
          {
            name: SKILL_MARKETPLACE,
            repo: SKILL_MARKETPLACE_REPO,
            source: "github",
            url: "",
            ref: "",
            dir: CHECKOUT,
            owner: "AI Platform",
            plugins: this.entries.filter((e) => e.kind === "plugin").length,
            skills: this.entries.filter((e) => e.kind === "skill").length,
            shallow: false,
            readAt: timestampFromDate(this.readAt),
            ...(this.refreshedAt ? { refreshedAt: timestampFromDate(this.refreshedAt) } : {}),
            error: this.registryError,
            issues: [],
          },
        ];
    return { registries: regs, error: this.listError, expectedMarketplace: SKILL_MARKETPLACE, epoch: BigInt(this.epoch) };
  }

  /** The World's report of a setup terminal's exit: exit 0 is setup done. */
  setupExited(name: string, code: number): void {
    const i = this.installed.get(instKey("skill", name));
    if (!i || code !== 0) return;
    i.setupDone = true;
    this.bump();
  }

  /** skill.search --fresh: Claude Code updates the checkout (now), or the failure set for skill.search. Returns the failure. */
  private refreshNow(): string {
    const fail = this.failures.get("skill.search") ?? "";
    this.registryError = fail;
    if (!fail) {
      this.readAt = new Date();
      this.refreshedAt = new Date();
    }
    this.bump();
    return fail;
  }

  // -------------------------------------------------------------------------------------
  // skill.*

  /** The entry a command names: <name> or <name>@<marketplace>, with --kind; the daemon's refusals. */
  private entry(nameArg: string, kind: string): Entry {
    const [name = "", market] = nameArg.split("@");
    const found = this.catalogue().filter((e) => e.name === name && (!kind || e.kind === kind) && (!market || (e.kind === "plugin" && market === SKILL_MARKETPLACE)));
    if (found.length === 0) throw new CommandError("invalid", `no ${kind || "plugin or skill"} named "${nameArg}" in the marketplace`);
    if (found.length > 1) throw new CommandError("invalid", `"${name}" is both a plugin and a skill; choose one with --kind plugin or --kind skill`);
    return found[0] as Entry;
  }

  /**
   * asks_plugin.go installSkillAsk: what a sandboxed thread's skill.install asks. Claude Code loads what it
   * installs in every new session, in Code Foundry and outside it; a Claude Code plugin's hooks and MCP
   * servers run programs as the user there.
   */
  private installAsk(a: Record<string, string>): MockAsk | null {
    const e = this.entry(a.skill ?? "", a.kind ?? "");
    const from = `It comes from the marketplace ${SKILL_MARKETPLACE} (${e.tier})${e.by ? `, by ${e.by}` : ""}`;
    let what = "skill", name = e.name;
    let note = `${from}. Claude Code loads it in every new session, in Code Foundry and outside it.`;
    if (e.setupScript) note += " It has a setup script, which runs outside the sandbox when it is set up.";
    if (e.kind === "plugin") {
      what = "Claude Code plugin";
      name = `${e.name}@${SKILL_MARKETPLACE}`;
      note = `${from}. Claude Code loads it in every new session, in Code Foundry and outside it, and its hooks and MCP servers run programs as you there.`;
    }
    shown("name", e.name + e.by);
    return {
      title: `Install the ${what} ${e.name}?`, summary: `Install the ${what} ${e.name}`, command: "", note, allow: "Install", deny: DENY_LABEL, inThread: false,
      call: { command: "skill.install", args: { skill: name, kind: e.kind, "asked-entry": entryDigest(e) } },
    };
  }

  /** asks_skill.go skillFrom: where an installed one comes from, as a card says it. */
  private fromLine(i: Inst): string {
    const e = this.entries.find((x) => x.kind === i.kind && x.name === i.name);
    return `It comes from the marketplace ${i.registry}${e?.tier ? ` (${e.tier})` : ""}${e?.by ? `, by ${e.by}` : ""}.`;
  }

  /** asks_skill.go installedOne: the installed one that a call names. None, several, or a local skill refuse the call. */
  private installedOne(name: string, kind: string): Inst {
    const i = this.inst(name, kind);
    if (!i.registry) throw new CommandError("invalid", `${name} is a local skill, which Code Foundry did not install: only removing it is for it`);
    return i;
  }

  /** asks_skill.go setupSkillAsk: skill.setup's question; the script runs in a terminal of the thread's. */
  private setupAsk(a: Record<string, string>): MockAsk | null {
    const plan = this.setupPlan(a.skill ?? "");
    const line = `/bin/sh ${plan.script}`, dir = this.dirOf(plan.i);
    shown("skill", plan.i.name);
    shown("run", line);
    shown("cwd", dir);
    return {
      title: `Run the setup script of the skill ${plan.i.name} outside the sandbox?`, summary: `Set up the skill ${plan.i.name}`, command: line,
      note: `It runs in ${tildePath(dir)}, in a terminal of its own. A script that changes before you allow it does not run.`, allow: "Run setup", deny: DENY_LABEL, inThread: false,
      call: { command: "skill.setup", args: { skill: plan.i.name, "asked-setup": this.setupDigest(plan) } },
    };
  }

  /** asks_skill.go enableSkillAsk: skill.enable's question, for turning on a marketplace's plugin or skill that is off. */
  private enableAsk(a: Record<string, string>): MockAsk | null {
    if (a.enabled === "false" || a.plugin) return null;
    const i = this.installedOne(a.skill ?? "", a.kind ?? "");
    if (i.enabled) return null;
    shown("skill", i.name);
    return {
      title: `Enable the ${askWhat(i)}?`, summary: `Enable the ${askWhat(i)}`, command: "", note: this.fromLine(i) + loads(i.kind, "it"), allow: "Enable", deny: DENY_LABEL, inThread: false,
      call: { command: "skill.enable", args: { skill: installedId(i), kind: i.kind, enabled: "true" } },
    };
  }

  /**
   * asks_skill.go updateSkillAsk: skill.update's question, for one or for every one with an update on offer. Claude Code
   * decides whether a plugin has one, so a plugin named asks always, and a skill only when its marketplace has a newer one.
   */
  private updateAsk(a: Record<string, string>): MockAsk | null {
    if (a.check === "true") return null;
    if (a.skill) {
      const i = this.installedOne(a.skill, a.kind ?? "");
      const to = this.offer(i);
      if (i.kind === "skill" && !to) return null;
      shown("skill", i.name);
      const from = to && i.version ? ` It goes from ${i.version} to ${to}.` : "";
      return {
        title: `Update the ${askWhat(i)}?`, summary: `Update the ${askWhat(i)}`, command: "", note: this.fromLine(i) + from + loads(i.kind, "the new version"), allow: "Update", deny: DENY_LABEL, inThread: false,
        call: { command: "skill.update", args: { skill: installedId(i), kind: i.kind, "asked-offers": offersArg({ [installedId(i)]: to }) } },
      };
    }
    const ups = [...this.installed.values()].filter((i) => this.offer(i) !== "" && (!a.kind || i.kind === a.kind));
    if (ups.length === 0) return null;
    for (const i of ups) shown("skill", i.name);
    const names = ups.map((i) => `${i.name} ${this.offer(i)}`).join(", ");
    const plugins = ups.some((i) => i.kind === "plugin");
    const load = ` Claude Code loads the new versions in every new session, in Code Foundry and outside it${plugins ? ", and a plugin's hooks and MCP servers run programs as you there" : ""}.`;
    const asked = offersArg(Object.fromEntries(ups.map((i) => [installedId(i), this.offer(i)])));
    return {
      title: "Update the plugins and skills that have an update?", summary: `Update ${names}`, command: "", allow: "Update", deny: DENY_LABEL, inThread: false,
      note: `On offer: ${names}.${load} If another update is on offer by the time you allow it, nothing is updated.`,
      call: { command: "skill.update", args: { ...(a.kind ? { kind: a.kind } : {}), "asked-offers": asked } },
    };
  }

  /** asks_skill.go setupDigest: what a setup's question shows of it, where it runs and the command. */
  private setupDigest(plan: { i: Inst; script: string }): string {
    return confirmDigest(`${this.dirOf(plan.i)}\0/bin/sh ${plan.script}`);
  }

  /** Store.UpdateAsked: an update held to the offers its question named refuses one it would make that they do not name. */
  private heldTo(targets: Inst[], held: Record<string, string>): void {
    for (const i of targets) {
      const to = this.offer(i);
      if (i.kind === "skill" && !to && !i.missing) continue; // it changes nothing
      const id = installedId(i);
      if (!(id in held)) throw new ConnectError(`the user was not asked about updating ${id}; nothing was updated`, Code.FailedPrecondition);
      if (held[id] !== to) throw new ConnectError(`${id} has another update on offer now than the one the user was asked about; nothing was updated`, Code.FailedPrecondition);
    }
  }

  /** What is installed under a command's name (installed things are found on disk, the catalogue aside). */
  private inst(nameArg: string, kind: string): Inst {
    const [name = ""] = nameArg.split("@");
    const found = [...this.installed.values()].filter((i) => i.name === name && (!kind || i.kind === kind));
    if (found.length === 0) throw new CommandError("invalid", `no installed ${kind || "plugin or skill"} named "${nameArg}"`);
    if (found.length > 1) throw new CommandError("invalid", `"${name}" is both a plugin and a skill; choose one with --kind plugin or --kind skill`);
    return found[0] as Inst;
  }

  /** skillUninstallConfirm: the question and the text under it, in the Skills page's Uninstall dialog's words. */
  private uninstallQuestion(ref: string, kind: string): [string, string] {
    const [name = "", registry = ""] = ref.split("@");
    const i = [...this.installed.values()].find((x) => x.name === name && (!kind || x.kind === kind) && (!registry || x.registry === registry));
    const keeps = "Threads that are running keep it until they restart.";
    const n = i?.kind === "plugin" ? (this.entries.find((x) => x.kind === "plugin" && x.name === i.name)?.skills.length ?? 0) : 0;
    const goes = !i ? keeps
      : i.kind !== "plugin" ? `Its folder is deleted. ${keeps}`
      : n === 0 ? keeps
      : n === 1 ? `Its skill goes with it. ${keeps}`
      : `Its ${String(n)} skills go with it. Threads that are running keep them until they restart.`;
    return [`Uninstall ${name}?`, `${goes} You can install it again later.`];
  }

  /** Store.Setup: a skill Code Foundry recorded with a setup script (a local one has no record, so none). */
  private setupPlan(name: string): { i: Inst; script: string } {
    const i = this.inst(name, "skill");
    const e = i.registry ? this.entries.find((x) => x.kind === "skill" && x.name === i.name) : undefined;
    if (!e?.setupScript) throw new CommandError("invalid", `skill ${i.name} has no setup script`);
    return { i, script: e.setupScript.slice(e.path.length + 1) };
  }

  private local(i: Inst, op: string): void {
    if (!i.registry) throw new CommandError("invalid", `skill ${i.name} is local (Code Foundry did not install it), so it cannot be ${op}: its folder is yours to delete`);
  }

  /** The command's failure, when one is set; after the first step, like a real one. */
  private async step(cmd: string, steps = 2): Promise<void> {
    for (let n = 0; n < steps; n++) {
      await new Promise((r) => setTimeout(r, STEP_MS));
      const fail = this.failures.get(cmd);
      if (fail) throw new CommandError("unavailable", fail, true);
    }
  }

  private what(i: { kind: Kind; name: string; registry: string }): string {
    return i.kind === "plugin" && i.registry ? `plugin ${i.name}@${i.registry}` : `${i.kind} ${i.name}`;
  }

  /** SkillChange: what a skill verb did; an empty or false field is left out, as the daemon's omitempty does. */
  private change(op: string, i: Inst, extra: Record<string, unknown> = {}): string {
    const all: Record<string, unknown> = { op, kind: i.kind, name: i.name, registry: i.registry, version: i.version, dir: this.dirOf(i), ...extra };
    return JSON.stringify(Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined && v !== "" && v !== false)));
  }

  private record(name: string, args: Record<string, string>, allowed: string[]): void {
    for (const k of Object.keys(args)) if (!allowed.includes(k)) throw new CommandError("invalid", `unknown argument "${k}"`);
    this.calls.push(`${name} ${JSON.stringify(args)}`);
  }

  private setupLine(i: Inst): string {
    const e = this.entries.find((x) => x.kind === "skill" && x.name === i.name);
    if (i.kind !== "skill" || !e?.setupScript || i.setupDone) return "";
    return `\nit has a setup script (${e.setupScript.slice(e.path.length + 1)}); run it in a terminal with: code-foundry skill setup ${i.name}`;
  }

  /** SkillRegistryView of each marketplace, and the list's error (browseView). */
  private registryViews(): { registries: RegistryView[]; error: string } {
    const registries = (this.registries().registries ?? []).map((r) => ({
      name: r.name ?? "",
      ...(r.repo ? { repo: r.repo } : {}),
      ...(r.source ? { source: r.source } : {}),
      dir: r.dir ?? "",
      ...(r.owner ? { owner: r.owner } : {}),
      plugins: r.plugins ?? 0,
      skills: r.skills ?? 0,
      ...(r.shallow ? { shallow: true } : {}),
      readAt: goTime(this.readAt),
      ...(r.error ? { error: r.error } : {}),
      ...(r.issues?.length ? { issues: r.issues } : {}),
    }));
    return { registries, error: this.listError };
  }

  /** browseView: one page of hits with what is installed of each, the marketplaces, errors. */
  private browseView(hits: Entry[], total: number, refreshError: string): BrowseView {
    const entries = hits.map((e): EntryView => {
      const i = this.instOf(e);
      const update = i ? this.offer(i) : "";
      return {
        kind: e.kind,
        tier: e.tier,
        name: e.name,
        ...(e.description ? { description: e.description } : {}),
        ...(e.by ? { by: e.by } : {}),
        ...(e.version ? { version: e.version } : {}),
        ...(e.declaredVersion ? { declaredVersion: e.declaredVersion } : {}),
        lastUpdated: goTime(e.lastUpdated, true),
        registry: SKILL_MARKETPLACE,
        ...(e.path ? { path: e.path } : {}),
        ...(e.keywords.length ? { keywords: e.keywords } : {}),
        ...(e.skills.length ? { skills: e.skills } : {}),
        ...(e.setupScript ? { setupScript: e.setupScript } : {}),
        ...(i ? { installed: i.enabled ? "enabled" : "disabled", ...(i.version ? { installedVersion: i.version } : {}) } : {}),
        ...(update ? { update } : {}),
      };
    });
    const { registries, error } = this.registryViews();
    return { total, entries, registries, ...(error ? { error } : {}), ...(refreshError ? { refreshError } : {}) };
  }

  commands(world: World): CommandEntry[] {
    return [
      verb("skill.list", {
        run: async (_c, a) => {
          this.record("skill.list", a, ["skill", "worktree", "user", "app"]);
          // A repeatable arg travels as its values joined by newlines.
          const worktree = (a.worktree ?? "").split("\n").filter(Boolean);
          const folders = worktree.length > 0 || a.user === "true" || !!a.app;
          const list = await world.operationResult("skill.list", { ...(a.skill ? { skill: a.skill } : {}), ...(worktree.length ? { worktree } : {}), ...(a.user === "true" ? { user: true } : {}), ...(a.app ? { app: a.app } : {}) }) as SkillListResult;
          return { message: folders ? formatFolderSkills(list.folders) : formatInstalledSkills(list), resultJson: JSON.stringify(list) };
        },
      }),
      verb("skill.search", {
        run: async (_c, a) => {
          this.record("skill.search", a, ["query", "tier", "kind", "limit", "after", "fresh"]);
          let refreshError = "";
          if (a.fresh === "true") {
            if (!this.noRegistries) await new Promise((r) => setTimeout(r, STEP_MS * 3));
            refreshError = this.refreshNow();
            // A fetch that failed with no marketplace to show is the command's own failure.
            if (refreshError && this.registryViews().registries.length === 0) throw new CommandError("unavailable", refreshError, true);
          }
          const found = await world.operationResult("skill.search", {
            ...(a.query ? { query: a.query } : {}), ...(a.kind ? { kind: a.kind } : {}), ...(a.tier ? { tier: a.tier } : {}), limit: Number(a.limit ?? 50), ...(a.after ? { after: a.after } : {}),
          }) as SkillSearchResult;
          const { hits, total } = searchEntries(this.catalogue(), { text: a.query ?? "", tier: (a.tier ?? "") as Tier | "", kind: (a.kind ?? "") as Kind | "", limit: Number(a.limit ?? 50), offset: cursor(a.after).start });
          const v = { ...this.browseView(hits, total, refreshError), next: found.next };
          const warnings = refreshError ? [`the marketplaces were not updated: ${refreshError}`] : [];
          return { message: formatSkillSearch(v), resultJson: JSON.stringify(found), ...(warnings.length ? { warnings } : {}) };
        },
      }),
      verb("skill.install", {
        asks: (_c, a) => this.installAsk(a),
        run: async (_c, a) => {
          this.record("skill.install", a, ["skill", "kind", "reason"]);
          const e = this.entry(a.skill ?? "", a.kind ?? "");
          if (a["asked-entry"] && a["asked-entry"] !== entryDigest(e)) {
            throw new ConnectError(`${a.skill ?? ""} in the marketplaces is not what the user was asked about any more; nothing was installed`, Code.FailedPrecondition);
          }
          const had = this.instOf(e);
          if (had) return { message: `${this.what(had)} ${had.version} is installed already`, resultJson: this.change("install", had, { unchanged: true }) };
          const taken = this.installed.get(instKey(e.kind, e.name));
          if (taken && e.kind === "skill") throw new CommandError("invalid", `skill ${e.name}: ${SKILLS_DIR}/${e.name} is in the way (Code Foundry did not install it from ${SKILL_MARKETPLACE})`);
          await this.step("skill.install", e.kind === "plugin" ? 3 : 2);
          const i: Inst = { kind: e.kind, name: e.name, registry: SKILL_MARKETPLACE, version: e.version, lastUpdated: e.kind === "plugin" ? new Date() : e.lastUpdated, enabled: true, setupDone: !e.setupScript };
          this.installed.set(instKey(e.kind, e.name), i);
          this.bump();
          return { message: `installed ${this.what(i)} ${i.version} from ${SKILL_MARKETPLACE}${i.kind === "skill" ? ` (${this.dirOf(i)})` : ""}${this.setupLine(i)}`, resultJson: this.change("install", i, { needsSetup: !i.setupDone }) };
        },
      }),
      verb("skill.enable", {
        asks: (_c, a) => this.enableAsk(a),
        confirmIf: othersAsked((_c, a) => a.enabled === "false" && !a.plugin),
        run: async (_c, a) => (a.plugin ? this.pluginSkill(world, a) : this.toggle("skill.enable", a, a.enabled !== "false")),
      }),
      verb("skill.update", {
        asks: (_c, a) => this.updateAsk(a),
        run: async (_c, a) => {
          this.record("skill.update", a, ["skill", "kind", "check", "reason"]);
          if (a.check === "true") {
            const sorted = [...this.installed.values()].sort((x, y) => x.name.toLowerCase().localeCompare(y.name.toLowerCase()) || x.kind.localeCompare(y.kind));
            const views = sorted
              .filter((i) => this.offer(i) !== "" && (!a.kind || i.kind === a.kind) && (!a.skill || i.name === a.skill || installedId(i) === a.skill))
              .map((i) => ({ kind: i.kind, name: i.name, ...(i.registry ? { registry: i.registry } : {}), ...(i.version ? { version: i.version } : {}), update: this.offer(i), enabled: i.enabled }));
            // Each offer: the version on offer, and the one installed as previousVersion.
            const offers = views.map((v) => ({ op: "update", kind: v.kind, name: v.name, ...(v.registry ? { registry: v.registry } : {}), version: v.update, ...(v.version ? { previousVersion: v.version } : {}) }));
            return { message: formatSkillUpdates(views), resultJson: JSON.stringify({ items: offers }) };
          }
          const targets = a.skill ? [this.inst(a.skill, a.kind ?? "")] : [...this.installed.values()].filter((i) => this.offer(i) !== "" && (!a.kind || i.kind === a.kind));
          if (a["asked-offers"]) this.heldTo(targets.filter((i) => i.registry), JSON.parse(a["asked-offers"]) as Record<string, string>);
          const changes: string[] = [];
          const lines: string[] = [];
          for (const i of targets) {
            this.local(i, "updated");
            const to = this.offer(i);
            if (i.missing) {
              await this.step("skill.update");
              i.missing = false;
              lines.push(`reinstalled ${this.what(i)}`);
              changes.push(this.change("update", i));
              continue;
            }
            if (!to) {
              lines.push(`${this.what(i)} ${i.version} is up to date`);
              changes.push(this.change("update", i, { unchanged: true }));
              continue;
            }
            await this.step("skill.update");
            const from = i.version;
            const e = this.entries.find((x) => x.kind === i.kind && x.name === i.name);
            i.version = to;
            i.lastUpdated = i.kind === "plugin" ? new Date() : (e?.lastUpdated ?? new Date());
            if (e?.setupScript) i.setupDone = false;
            lines.push(`updated ${this.what(i)} ${from} → ${to}${this.setupLine(i)}`);
            changes.push(this.change("update", i, { previousVersion: from, needsSetup: !i.setupDone }));
          }
          if (changes.length > 0) this.bump();
          return { message: lines.join("\n") || "every plugin and skill is up to date", resultJson: `{"items":[${changes.join(",")}]}` };
        },
      }),
      verb("skill.uninstall", {
        confirm: (_c, a) => this.uninstallQuestion(a.skill ?? "", a.kind ?? ""),
        run: async (_c, a) => {
          this.record("skill.uninstall", a, ["skill", "kind"]);
          const i = this.inst(a.skill ?? "", a.kind ?? "");
          this.local(i, "uninstalled");
          await this.step("skill.uninstall");
          this.installed.delete(instKey(i.kind, i.name));
          this.bump();
          return { message: `uninstalled ${this.what(i)}`, resultJson: this.change("uninstall", i) };
        },
      }),
      verb("skill.setup", {
        asks: (_c, a) => this.setupAsk(a),
        // Store.Setup's plan, which an unnamed caller's question shows before anything else is checked.
        callDetail: (_ctx, a) => {
          const { i, script } = this.setupPlan(a.skill ?? "");
          return `It runs ${JSON.stringify(`/bin/sh ${script}`)} in ${JSON.stringify(this.dirOf(i))}`;
        },
        run: async (ctx, a) => {
          this.record("skill.setup", a, ["skill", "reason"]);
          if (!ctx?.activeThreadId && !ctx?.activeWorktreePath && !ctx?.activeProjectId) throw new CommandError("invalid", "select a thread or project first");
          const plan = this.setupPlan(a.skill ?? "");
          const { i, script } = plan;
          if (a["asked-setup"] && a["asked-setup"] !== this.setupDigest(plan)) {
            throw new ConnectError(`the setup of the skill ${i.name} is not what the user was asked about any more; nothing ran`, Code.FailedPrecondition);
          }
          await this.step("skill.setup", 1);
          const t = this.deps.startSetup(ctx, i.name, this.dirOf(i), script);
          if (!t) throw new CommandError("invalid", "select a thread or project first");
          return { message: `running ${i.name}'s setup (${script}) in terminal ${t.id}`, resultJson: JSON.stringify(((await world.operationResult("terminal.list", { terminal: t.id })) as { items: unknown[] }).items[0] ?? {}) };
        },
      }),
    ];
  }

  /** skill.enable --plugin: one of a Code Foundry plugin's skills on or off for every thread. */
  private pluginSkill(world: World, a: Record<string, string>): InvokeOut {
    this.record("skill.enable", a, ["skill", "plugin", "enabled", "kind", "reason"]);
    if (a.kind !== undefined) throw new CommandError("invalid", "a Code Foundry plugin's skill is a skill: --kind is for one of a marketplace");
    const on = a.enabled !== "false", plugin = a.plugin ?? "", name = a.skill ?? "";
    world.plugins.setSkill(plugin, name, on);
    return { message: `turned ${on ? "on" : "off"} skill ${name} of plugin ${plugin}`, resultJson: JSON.stringify({ op: on ? "enable" : "disable", kind: "skill", name, plugin }) };
  }

  private async toggle(name: string, a: Record<string, string>, enable: boolean): Promise<InvokeOut> {
    this.record(name, a, ["skill", "enabled", "plugin", "kind", "reason"]);
    const i = this.inst(a.skill ?? "", a.kind ?? "");
    this.local(i, enable ? "enabled" : "disabled");
    const op = enable ? "enable" : "disable";
    if (i.enabled === enable) return { message: `${this.what(i)} is ${op}d already`, resultJson: this.change(op, i, { unchanged: true }) };
    await this.step(name);
    i.enabled = enable;
    this.bump();
    return { message: `${op}d ${this.what(i)}${i.kind === "skill" ? ` (${this.dirOf(i)})` : ""}`, resultJson: this.change(op, i) };
  }

  /** POST /__mock/skills: the failure and registry controls (see the file comment). */
  control(q: URLSearchParams): Record<string, unknown> {
    const many = Number(q.get("many") ?? 0);
    if (many > 0) {
      // A marketplace too long for one page.
      const from = this.entries.length;
      for (let i = 1; i <= many; i++) this.entries.push(skill("community", "generated", `generated-${String(from + i).padStart(4, "0")}`, "Mock", "2026-10-01", "A generated skill for a long list.", ["generated"]));
      this.bump();
    }
    const fail = q.get("fail");
    if (fail) {
      const msg = q.get("error") ?? "";
      if (msg) this.failures.set(fail, msg);
      else this.failures.delete(fail);
    }
    let changed = false;
    if (q.has("registries")) {
      this.noRegistries = q.get("registries") === "none";
      changed = true;
    }
    if (q.has("listError")) {
      this.listError = q.get("listError") ?? "";
      changed = true;
    }
    if (q.has("pluginsError")) {
      this.pluginsError = q.get("pluginsError") ?? "";
      changed = true;
    }
    if (changed || q.get("epoch") === "1") this.bump();
    return this.state();
  }

  /** GET /__mock/skills. */
  state(): Record<string, unknown> {
    return {
      epoch: this.epoch,
      calls: this.calls,
      failures: Object.fromEntries(this.failures),
      installed: [...this.installed.values()].map((i) => ({ kind: i.kind, name: i.name, version: i.version, enabled: i.enabled, setupDone: i.setupDone, local: !i.registry })),
    };
  }
}
