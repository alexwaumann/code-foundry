/**
 * The theme commands the daemon computes from its settings and the theme set
 * (internal/command/commands_theme.go, commands_theme_open.go, commands_theme_ask.go):
 * theme.list, theme.open, theme.set and theme.ask. The user-theme files' commands are
 * mock/userThemes.ts's.
 */
import { themeById, themesFor } from "../../src/themes";
import { type CommandEntry, verb } from "../command";
import { CommandError } from "../errors";
import { goQuote } from "../invoke";
import { threadRecord } from "../publicRecords";
import { themeShowing, themeSchemeNote } from "../themeSlots";
import type { World } from "../world";

type Scheme = "dark" | "light";

const SLOT_KEY: Record<Scheme, string> = { dark: "appearance.theme_dark", light: "appearance.theme_light" };

/** theme.ask's cap on the description, in bytes (MaxThemeAskBytes). */
const MAX_ASK_BYTES = 4 << 10;

/** A theme of the set (the user's, then the curated ones) by id. */
function byId(world: World, id: string): { id: string; name: string; scheme: string; user: boolean } | undefined {
  const u = world.themes.userTheme(id);
  if (u) return { id: u.id, name: u.name, scheme: u.scheme, user: true };
  const c = themeById.get(id);
  return c ? { id: c.id, name: c.name, scheme: c.scheme, user: false } : undefined;
}

/** themeShowing of the settings now. */
const showing = (world: World) => themeShowing(world.settings.value("appearance.theme"));

/** themeResult: msg, and the theme as theme.list has it now. */
async function themeResult(world: World, message: string, id: string): Promise<{ message: string; resultJson: string }> {
  const { themes } = (await world.operationResult("theme.list", { theme: id })) as { themes: unknown[] };
  return { message, resultJson: JSON.stringify(themes[0]) };
}

/** setSlot: writes a scheme's slot and says what it shows now. */
function setSlot(world: World, scheme: Scheme, id: string): Promise<{ message: string; resultJson: string }> {
  const key = SLOT_KEY[scheme];
  world.settings.update({ [key]: id });
  const t = byId(world, world.settings.value(key));
  const message = `${scheme} theme = ${t?.name ?? ""} (${t?.id ?? ""})` + themeSchemeNote(world.settings.value("appearance.theme"), showing(world), scheme);
  return themeResult(world, message, t?.id ?? "");
}

/** themeList: the scheme, then each scheme's themes (the user's first, marked), then the files that did not load. */
async function themeList(world: World): Promise<{ message: string; resultJson: string }> {
  const pref = world.settings.value("appearance.theme");
  const shows = showing(world);
  const slot: Record<Scheme, string> = { dark: world.settings.value(SLOT_KEY.dark), light: world.settings.value(SLOT_KEY.light) };
  const snap = world.themes.snapshot();
  const user = snap.user ?? [];
  let sb = `scheme: ${pref} (appearance.theme)`;
  if (pref === "system" && shows !== "") sb += `, currently ${shows}`;
  sb += "\n";
  for (const scheme of ["dark", "light"] as const) {
    sb += `\n${scheme} themes (${SLOT_KEY[scheme]}):\n`;
    const ts = [
      ...user.filter((t) => t.scheme === scheme).map((t) => ({ id: t.id ?? "", name: t.name ?? "", pair: t.pair ?? "", user: true, from: t.from ?? "", createdBy: t.createdBy ?? "" })),
      ...themesFor(scheme).map((t) => ({ id: t.id, name: t.name, pair: t.pair ?? "", user: false, from: "", createdBy: "" })),
    ];
    const w = Math.max(0, ...ts.map((t) => t.id.length));
    for (const t of ts) {
      const sel = t.id === slot[scheme];
      let line = `${sel ? "*" : " "} ${t.id.padEnd(w)}  ${t.name}`;
      if (t.user) line += `  [yours${t.from ? `, from ${t.from}` : ""}${t.createdBy ? `, by thread ${t.createdBy}` : ""}]`;
      sb += `${line}\n`;
    }
  }
  sb += "\nchange one of yours with theme open <id> (the app's editor), or save a new version with theme save (theme list <id> prints the file to start from)\n";
  const issues = (snap.issues ?? []).map((i) => ({ file: i.file ?? "", message: i.message ?? "" }));
  if (issues.length > 0) {
    sb += `not loaded (fix the file in ${snap.dir ?? ""}, or remove it with theme delete --file <name>):\n`;
    for (const i of issues) sb += `  ${i.file}: ${i.message}\n`;
  }
  return { message: sb.trimEnd(), resultJson: JSON.stringify(await world.operationResult("theme.list")) };
}

export function commands(world: World): CommandEntry[] {
  const userIds = () => (world.themes.snapshot().user ?? []).map((t) => t.id ?? "");
  return [
    verb("theme.list", {
      enums: { theme: { values: () => world.settings.themeSet().themes.map((t) => t.id), miss: (v) => `no theme ${goQuote(v)} (theme list prints the ids)` } },
      run: async (_c, a) => {
        const id = a.theme ?? "";
        if (!id) return themeList(world);
        const { text, warnings } = await world.themes.fileOf(id);
        return { message: text, resultJson: JSON.stringify(await world.operationResult("theme.list", { theme: id })), ...(warnings.length ? { warnings } : {}) };
      },
    }),
    // commands_theme_open.go: the Themes page, for a slot or in the editor on one theme (a curated one, or with --copy any, copied first).
    verb("theme.open", {
      enums: { theme: { values: () => world.settings.themeSet().themes.map((t) => t.id), miss: (v) => `no theme ${goQuote(v)} (theme list prints the ids)` } },
      run: async (c, a) => {
        const id = a.theme ?? "";
        if (!id && a.copy === "true") throw new CommandError("invalid", `argument "copy": give the theme to copy`);
        if (!id) {
          const res = world.emitTo({ intent: { case: "showView", value: { name: a.slot ? `themes.${a.slot}` : "themes" } } });
          return { ...(await res.cliResult(c)), resultJson: JSON.stringify({ windows: res.windows }) };
        }
        if (a.slot !== undefined) throw new CommandError("invalid", `argument "slot": give a theme or a slot: a theme opens on its own scheme`);
        let theme = id, copied = "", msg = "";
        if (!world.themes.isUser(id) || a.copy === "true") {
          const t = world.themes.duplicate(c, id);
          copied = id;
          theme = t.id;
          msg = `copied ${id} to ${t.name} (${t.id}); `;
        }
        const res = world.emitTo({ intent: { case: "showView", value: { name: `themes.edit.${theme}` } } });
        const json = JSON.stringify({ windows: res.windows, theme, ...(copied && { copiedFrom: copied }) });
        if (!c?.activeView && res.windows > 0) return { message: `${msg}editing ${theme} in the Themes page (windows=${String(res.windows)})`, resultJson: json };
        const out = await res.cliResult(c);
        return { ...out, message: msg && out.message ? msg + out.message : out.message, resultJson: json };
      },
    }),
    verb("theme.set", {
      enums: { theme: { values: () => world.settings.themeSet().themes.map((t) => t.id), miss: (v) => `no theme ${goQuote(v)} (theme list prints the ids)` } },
      run: (_c, a) => {
        const t = byId(world, a.theme ?? "");
        if (!t) throw new CommandError("invalid", `argument "theme": no theme ${goQuote(a.theme ?? "")} (theme list prints the ids)`);
        return setSlot(world, t.scheme as Scheme, t.id);
      },
    }),
    verb("theme.ask", {
      enums: { pair: { values: userIds, miss: (v) => pairMiss(world, v) } },
      run: async (_c, a) => {
        const ask = (a.description ?? "").trim();
        let pair: { name: string; scheme: string } | undefined;
        if (a.pair) {
          const t = byId(world, a.pair);
          if (!t) throw new CommandError("invalid", `no theme ${goQuote(a.pair)} among yours (theme list marks them)`);
          if (!t.user) throw new CommandError("invalid", `${goQuote(a.pair)} is a curated theme; copy it first (theme open ${a.pair} copies it to edit)`);
          pair = t;
        }
        if (ask === "" && !pair) throw new CommandError("invalid", "describe the theme (or give --pair)");
        const bytes = new TextEncoder().encode(ask).length;
        if (bytes > MAX_ASK_BYTES) throw new CommandError("invalid", `is ${String(bytes)} bytes; keep it under ${String(MAX_ASK_BYTES)}`);
        // ThemeAskMessage: the user's words, after the pair's request. The daemon puts the
        // context (where they asked, the slots, what to do) in the system prompt, which the mock has not.
        const prompt = pair ? `Make a ${pair.scheme === "dark" ? "light" : "dark"} pair for my theme ${pair.name}.\n\n${ask}`.trim() : ask;
        const args: Record<string, string> = { prompt, permission: a.permission || "auto", focus: a.focus ?? "true" };
        if (a.model) args.model = a.model;
        if (a.effort) args.effort = a.effort;
        const out = await world.newHomeThread(undefined, args);
        const id = (JSON.parse(out.resultJson) as { id: string }).id;
        const th = world.threads.get(id);
        const label = th?.name ? `${th.name} (${id})` : id;
        return { message: `started thread ${label} to make the theme (no project)`, resultJson: JSON.stringify(threadRecord(world.threadMsg(world.thread(id)))) };
      },
    }),
  ];
}

/** userThemeMiss: a curated theme says so; anything else is not one of the user's. */
function pairMiss(world: World, v: string): string {
  const t = byId(world, v);
  if (t && !t.user) return `${t.name} (${goQuote(v)}) is a curated theme; theme open ${v} copies it to edit`;
  return `no theme ${goQuote(v)} among yours (theme list marks them)`;
}
