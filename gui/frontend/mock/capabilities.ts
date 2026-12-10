/**
 * daemon.capabilities (internal/command/commands_capabilities.go): what this app can do, as an
 * index of groups and one group in detail. What holds for every daemon of this build (the
 * rendering list, the panel's prose, the skills every thread gets, the pages) is the daemon's
 * own answer, which cmd/mockgen writes to mock/gen/capabilities.json; the groups that follow
 * state (commands with the plugins', plugins, settings, memory, presence) are composed here
 * the way the daemon composes them.
 */
import { InstalledSkillState, SkillKind } from "../src/gen/codefoundry/v1/skill_pb";
import { PluginState } from "../src/gen/codefoundry/v1/plugin_pb";
import type { UiContext } from "../src/gen/codefoundry/v1/command_pb";
import { verb, type CommandEntry } from "./command";
import { daemonVersionJson, MOCK_BUILD, source } from "./daemonCommands";
import { CAPABILITIES, type CapabilityRow } from "./gen";
import { groups as settingGroups } from "./settings";
import type { World } from "./world";

/** A loaded group: the index line's count and summary, the --group text and JSON. */
interface Detail {
  count?: number;
  summary?: string;
  text: string;
  json: unknown;
}

/** capWidth: where --group commands wraps. */
const CAP_WIDTH = 110;

const pad = (s: string, n: number) => s + " ".repeat(Math.max(0, n - s.length));
const padLeft = (s: string, n: number) => " ".repeat(Math.max(0, n - s.length)) + s;

/** writeWrapped: head, then items joined by ", ", wrapped at width with continuation lines indented. */
function wrapped(head: string, items: string[], width: number): string {
  let out = "";
  let line = head;
  let onLine = 0;
  items.forEach((raw, i) => {
    const it = i < items.length - 1 ? `${raw},` : raw;
    if (onLine > 0 && line.length + 1 + it.length > width) {
      out += `${line}\n`;
      line = " ";
      onLine = 0;
    }
    if (onLine > 0 || line === " ") line += " ";
    line += it;
    onLine++;
  });
  return `${out}${line}\n`;
}

/** firstClause: s up to its first ": " or ". ". */
function firstClause(raw: string): string {
  let s = raw.trim();
  for (const sep of [": ", ". "]) {
    const i = s.indexOf(sep);
    if (i >= 0) s = s.slice(0, i);
  }
  return s.replace(/\.$/, "");
}

const genText = (g: string) => CAPABILITIES.texts[g] ?? "";

/** The daemon's own answer for a group, with its count as the index has it. */
function asGenerated(g: string): Detail {
  return { count: CAPABILITIES.groups.find((r) => r.name === g)?.count, text: genText(g), json: CAPABILITIES.details[g] };
}

/** pluginState (commands_plugin.go): the state's name in lower case, "unknown" for none. */
function pluginState(s: PluginState | undefined): string {
  const w = PluginState[s ?? PluginState.UNSPECIFIED].toLowerCase();
  return w === "unspecified" ? "unknown" : w;
}

function groupsOf(world: World, ctx: UiContext | undefined): Record<string, () => Detail> {
  const listed = () => world.listCommands(undefined, true);
  const plugins = () => world.plugins.list();
  return {
    build: () => {
      const src = source();
      // Its text past the version and commit lines (the source, the provenance's caveat, the pointer) is this build's.
      const rest = genText("build").split("\n").slice(1);
      const lines = [`build: Code Foundry ${MOCK_BUILD.version}`];
      if (MOCK_BUILD.commit) lines.push(`commit: ${MOCK_BUILD.commit}`);
      if (MOCK_BUILD.goVersion) lines.push(`go: ${MOCK_BUILD.goVersion}`);
      return { summary: `${MOCK_BUILD.version}, source ${src.url}`, text: [...lines, ...rest.filter((l) => !l.startsWith("commit: ") && !l.startsWith("go: "))].join("\n"), json: daemonVersionJson() };
    },
    commands: () => {
      const all = listed();
      const cats: { name: string; count: number; commands: { name: string; title: string }[] }[] = [];
      for (const c of all) {
        if (cats.at(-1)?.name !== c.category) cats.push({ name: c.category, count: 0, commands: [] });
        const cat = cats[cats.length - 1];
        if (!cat) continue;
        cat.count++;
        cat.commands.push({ name: c.name, title: c.title });
      }
      // The text's first two lines are the daemon's, with the counts.
      const [, second] = genText("commands").split("\n");
      let text = `commands: ${String(all.length)} in ${String(cats.length)} categories. \`code-foundry commands\` lists them with whether each is available here; \`code-foundry help <command>\` prints one's flags.\n${second ?? ""}\n`;
      for (const cat of cats) text += wrapped(`${cat.name} (${String(cat.count)}): `, cat.commands.map((c) => `${c.name} (${c.title})`), CAP_WIDTH);
      return {
        count: all.length,
        summary: `commands in ${String(cats.length)} categories: the CLI verbs, which most buttons and menu items run too`,
        text: text.replace(/\n$/, ""),
        json: { count: all.length, categories: cats },
      };
    },
    // The pages are view verbs of the daemon's registry, which plugins do not add to.
    pages: () => asGenerated("pages"),
    panel: () => {
      const gen = CAPABILITIES.details.panel as { surfaces: unknown[]; items: string; inline: string; rule: string };
      const extra = plugins().flatMap((p) => (p.surfaces ?? []).map((s) => ({ name: s.kind ?? "", command: s.showCommand ?? "", description: `${s.title ?? ""} (${s.scope ?? ""} scope, from the plugin ${p.name ?? ""})` })));
      const base = genText("panel");
      let text = base;
      if (extra.length > 0) {
        const at = base.lastIndexOf(gen.rule);
        text = `${base.slice(0, at)}Plugin surfaces (a thread or pr surface opens as a tab beside the thread, as above; others in each window):\n${extra.map((s) => `  ${pad(s.command, 24)} ${s.description}\n`).join("")}${gen.rule}`;
      }
      return {
        count: gen.surfaces.length + extra.length,
        summary: extra.length > 0 ? `surfaces (${String(extra.length)} from plugins) and the verb that opens each as a tab beside a thread` : "",
        text,
        json: { ...gen, plugin_surfaces: extra },
      };
    },
    rendering: () => asGenerated("rendering"),
    skills: () => {
      const gen = CAPABILITIES.details.skills as { shipped: { name: string; purpose: string; path: string }[] };
      const list = world.skills.list();
      const installed = (list.installed ?? [])
        .filter((i) => i.state !== InstalledSkillState.MISSING)
        .map((i) => ({
          kind: i.kind === SkillKind.PLUGIN ? "plugin" : "skill",
          name: i.name ?? "",
          ...(i.registry ? { registry: i.registry } : {}),
          enabled: i.enabled ?? false,
          ...(i.state === InstalledSkillState.LOCAL ? { local: true } : {}),
          ...(firstClause(i.description ?? "") ? { purpose: firstClause(i.description ?? "") } : {}),
        }));
      const err = list.pluginsError ?? "";
      const lines = genText("skills").split("\n");
      const head = lines.slice(0, 1 + 2 * gen.shipped.length).join("\n");
      const note = lines.at(-1) ?? "";
      let text = `${head}\n`;
      if (installed.length > 0) {
        text += "Installed for Claude Code, from the marketplace or local in ~/.claude/skills (code-foundry skill.* verbs; Settings, Skills):\n";
        for (const i of installed) text += `  ${i.kind} ${i.name} (${i.local ? "local" : (i.registry ?? "")}, ${i.enabled ? "enabled" : "disabled"}): ${i.purpose ?? ""}\n`;
      } else text += "Installed for Claude Code: none (code-foundry skill browse lists them; Settings, Skills).\n";
      if (err) text += `Installed plugins could not be listed: ${err}\n`;
      text += note;
      return {
        count: gen.shipped.length,
        summary: `skills every thread gets, ${String(installed.length)} more installed for Claude Code`,
        text,
        json: { shipped: gen.shipped, installed, ...(err ? { installed_error: err } : {}) },
      };
    },
    plugins: () => {
      const all = plugins();
      let text = `plugins: ${String(all.length)} installed. \`code-foundry plugin list\` shows their state, \`plugin browse\` the registries' plugins; building one is the code-foundry-plugin skill.\n`;
      const js = all.map((p) => {
        const cp = {
          name: p.name ?? "",
          version: p.version ?? "",
          enabled: p.enabled ?? false,
          state: pluginState(p.state),
          ...(p.description ? { description: p.description } : {}),
          commands: (p.commands ?? []).map((c) => ({ name: c.name ?? "", title: c.title ?? "" })),
          surfaces: (p.surfaces ?? []).map((s) => ({ name: s.kind ?? "", command: s.showCommand ?? "", description: s.title ?? "" })),
        };
        text += `${cp.name} ${cp.version} (${cp.state}): ${firstClause(cp.description ?? "")}\n`;
        if (cp.commands.length > 0) text += `  commands: ${cp.commands.map((c) => `${c.name} (${c.title})`).join(", ")}\n`;
        if (cp.surfaces.length > 0) text += `  surfaces: ${cp.surfaces.map((s) => `${s.description} (${s.command})`).join(", ")}\n`;
        return cp;
      });
      return { count: all.length, text: text.replace(/\n$/, ""), json: { plugins: js } };
    },
    settings: () => {
      const fields = world.settings.fields();
      const groups = settingGroups.map((g) => ({ id: g.id, title: g.title, ...(g.description ? { description: g.description } : {}), count: fields.filter((f) => f.group === g.id).length }));
      let text = `settings: ${String(fields.length)} in ${String(groups.length)} groups. \`code-foundry settings get --json\` gives each one's value, title, description, type and default; \`settings set <key> <value>\` changes one (the code-foundry-help skill's reference/settings.md describes them all).\n`;
      for (const g of groups) text += `  ${pad(g.id, 14)} ${padLeft(String(g.count), 3)}  ${g.description || g.title}\n`;
      return { count: fields.length, summary: `settings in ${String(groups.length)} groups; values with code-foundry settings get --json`, text: text.replace(/\n$/, ""), json: { count: fields.length, groups } };
    },
    memory: () => {
      const count = world.memory.json().entries.length;
      const commands = listed()
        .filter((c) => c.name.startsWith("memory."))
        .map((c) => ({ name: c.name, title: c.title }));
      let text = `memory: ${String(count)} standing preferences remembered. New threads get them in their system prompt, threads already open with their next message after a restart; when to save one is the code-foundry-help skill's "Remembering preferences".\n`;
      for (const c of commands) text += `  ${pad(c.name, 14)} ${c.title}\n`;
      return { count, text: text.replace(/\n$/, ""), json: { count, commands } };
    },
    presence: () => {
      const st = world.clients.presence();
      const thread = ctx?.activeThreadId ?? "";
      const res = { state: st.attended ? `${st.kind}+attended` : st.kind, attended: st.attended, windows: world.clients.windows(), ...(thread ? { thread } : {}), viewed: thread !== "" && world.logs.viewed(thread) };
      const text = formatPresence(st, res);
      return { summary: (text.replace(/^presence: /, "").split("\n")[0] ?? ""), text: `${text}\nThe same as \`code-foundry ui.presence\`.`, json: res };
    },
  };
}

/** presenceWords. */
const PRESENCE_WORDS = {
  none: "no app window is open",
  background: "the app's windows are hidden, minimized or covered",
  foreground: "an app window is visible, another app is in front",
} as const;

/** formatPresence (commands_ui_presence.go). */
export function formatPresence(st: ReturnType<World["clients"]["presence"]>, r: { state: string; windows: number; thread?: string; viewed: boolean }): string {
  const what = st.attended ? "the user is looking at the app" : PRESENCE_WORDS[st.kind];
  let out = `presence: ${r.state} (${what})\nwindows: ${String(r.windows)}`;
  if (!r.thread) return out;
  if (r.viewed && st.kind === "foreground") out += `\nthread ${r.thread}: viewed (a window shows it)`;
  else if (r.viewed) out += `\nthread ${r.thread}: viewed (a window has it open; the window is hidden or covered)`;
  else out += `\nthread ${r.thread}: not viewed (no window shows it)`;
  return out;
}

export function capabilitiesCommand(world: World): CommandEntry {
  return verb("daemon.capabilities", {
    run: (ctx, args) => {
      const groups = groupsOf(world, ctx);
      const g = args.group ?? "";
      if (g) {
        const d = groups[g]?.();
        return Promise.resolve({ message: d?.text ?? "", resultJson: JSON.stringify(d?.json ?? null) });
      }
      // capIndex: every group's line, its description the group's summary when it has one.
      const rows: CapabilityRow[] = [];
      let text = `Code Foundry ${MOCK_BUILD.version}${MOCK_BUILD.commit ? ` (commit ${MOCK_BUILD.commit.slice(0, 12)})` : ""}: what this app can do, by group.\n`;
      for (const row of CAPABILITIES.groups) {
        const d = groups[row.name]?.();
        // The group's own words: the generated description, unless it was that daemon's summary or its failure.
        const about = (row.error ? row.description.slice(0, row.description.indexOf(" (unavailable: ")) : row.description).trim();
        const r: CapabilityRow = { name: row.name, ...(d?.count !== undefined ? { count: d.count } : {}), description: d?.summary || about };
        rows.push(r);
        text += `${pad(r.name, 10)} ${padLeft(r.count === undefined ? "" : String(r.count), 4)}  ${r.description}\n`;
      }
      text += "Details: code-foundry daemon.capabilities --group <name> (--json for either).";
      return Promise.resolve({ message: text, resultJson: JSON.stringify({ version: MOCK_BUILD.version, groups: rows }) });
    },
  });
}
