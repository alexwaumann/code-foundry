/**
 * The theme commands the daemon computes from its settings and the theme set
 * (internal/command/commands_theme_reset.go, commands_theme_ask.go): theme.reset and
 * theme.ask. The user-theme files' commands are mock/userThemes.ts's.
 */
import { themeById, themesFor } from "../../src/themes";
import { type CommandEntry, verb } from "../command";
import { CommandError } from "../errors";
import { goJSON } from "../goJson";
import { goQuote } from "../invoke";
import { themeShowing, themeSchemeNote } from "../themeSlots";
import { themeCheck } from "../settingsRules";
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

/** themeName: "Name (id)", or the id that names no theme now. */
function themeName(world: World, id: string): string {
  const t = byId(world, id);
  return t ? `${t.name} (${id})` : `${id} (not a theme now)`;
}

/** themeShowing of the settings now. */
const showing = (world: World) => themeShowing(world.settings.value("appearance.theme"));

/** setSlot: writes a scheme's slot and says what it shows now. */
function setSlot(world: World, scheme: Scheme, id: string): { message: string; resultJson: string } {
  const key = SLOT_KEY[scheme];
  world.settings.update({ [key]: id });
  const t = byId(world, world.settings.value(key));
  const message = `${scheme} theme = ${t?.name ?? ""} (${t?.id ?? ""})` + themeSchemeNote(world.settings.value("appearance.theme"), showing(world), scheme);
  return { message, resultJson: goJSON({ key, id: t?.id ?? "", name: t?.name ?? "", scheme: t?.scheme ?? "" }) };
}

/** themeList: the scheme, then each scheme's themes (the user's first, marked), then the files that did not load. */
function themeList(world: World): { message: string; resultJson: string } {
  const pref = world.settings.value("appearance.theme");
  const shows = showing(world);
  const slot: Record<Scheme, string> = { dark: world.settings.value(SLOT_KEY.dark), light: world.settings.value(SLOT_KEY.light) };
  const snap = world.themes.snapshot();
  const user = snap.user ?? [];
  let sb = `scheme: ${pref} (appearance.theme)`;
  if (pref === "system" && shows !== "") sb += `, currently ${shows}`;
  sb += "\n";
  const entries: Record<string, unknown>[] = [];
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
      entries.push({ id: t.id, name: t.name, scheme, ...(t.pair ? { pair: t.pair } : {}), user: t.user, ...(t.from ? { from: t.from } : {}), ...(t.createdBy ? { created_by: t.createdBy } : {}), selected: sel });
    }
  }
  sb += "\nchange one of yours with theme edit <id> (the app's editor), or save a new version with theme save (theme show <id> prints the file to start from)\n";
  const issues = (snap.issues ?? []).map((i) => ({ file: i.file ?? "", message: i.message ?? "" }));
  if (issues.length > 0) {
    sb += `not loaded (fix the file in ${snap.dir ?? ""}, or remove it with theme delete --file <name>):\n`;
    for (const i of issues) sb += `  ${i.file}: ${i.message}\n`;
  }
  const json = { scheme: pref, ...(shows ? { showing: shows } : {}), dark: slot.dark, light: slot.light, themes: entries, dir: snap.dir ?? "", ...(issues.length ? { issues } : {}) };
  return { message: sb.trimEnd(), resultJson: goJSON(json) };
}

export function commands(world: World): CommandEntry[] {
  const ids = (scheme: Scheme) => world.settings.themeSet().themes.filter((t) => t.scheme === scheme).map((t) => t.id);
  const userIds = () => (world.themes.snapshot().user ?? []).map((t) => t.id ?? "");
  return [
    verb("theme.list", { run: () => Promise.resolve(themeList(world)) }),
    // commands_theme_edit.go: the Themes page editing one of the user's themes.
    verb("theme.edit", {
      enums: {
        theme: {
          values: userIds,
          miss: (v) => {
            const c = themeById.get(v);
            return c ? `${c.name} (${goQuote(v)}) is a curated theme; copy it first (theme duplicate ${v}) and edit the copy` : `no theme ${goQuote(v)} among yours (theme list marks them)`;
          },
        },
      },
      run: (c, a) => {
        const id = a.theme ?? "";
        const res = world.emitTo({ intent: { case: "showView", value: { name: `themes.edit.${id}` } } });
        if (!c?.activeView && res.windows > 0) return Promise.resolve({ message: `editing ${id} in the Themes page (windows=${String(res.windows)})`, resultJson: res.json() });
        return res.cliResult(c);
      },
    }),
    ...(["dark", "light"] as const).map((scheme) =>
      verb(`theme.set-${scheme}`, {
        enums: { theme: { values: () => ids(scheme), miss: (v) => themeCheck(world.settings.themeSet(), v, scheme)?.message ?? "" } },
        run: (_c, a) => Promise.resolve(setSlot(world, scheme, a.theme ?? "")),
      }),
    ),
    verb("theme.set-scheme", {
      run: (_c, a) => {
        world.settings.update({ "appearance.theme": a.scheme ?? "" });
        const pref = world.settings.value("appearance.theme");
        const name = (scheme: Scheme) => themeName(world, world.settings.value(SLOT_KEY[scheme]));
        let msg = `scheme = ${pref} (appearance.theme): `;
        msg += pref === "dark" || pref === "light" ? `the app shows ${name(pref)}` : `the app follows the Mac: ${name("dark")} when dark, ${name("light")} when light`;
        return Promise.resolve({ message: msg, resultJson: goJSON({ key: "appearance.theme", scheme: pref }) });
      },
    }),
    verb("theme.reset", {
      run: (_c, a) => {
        let scheme = a.slot ?? "";
        if (!scheme) scheme = showing(world);
        if (scheme !== "dark" && scheme !== "light") throw new CommandError("invalid", "the scheme is system and no app window says which the Mac shows: pass --slot dark or --slot light");
        const key = SLOT_KEY[scheme];
        const was = world.settings.value(key);
        world.settings.update({ [key]: "" });
        const now = world.settings.value(key);
        const t = byId(world, now);
        let msg = `${scheme} theme = ${t?.name ?? ""} (${t?.id ?? ""}), the default`;
        if (was !== "" && was !== t?.id) msg += `, was ${themeName(world, was)}`;
        msg += themeSchemeNote(world.settings.value("appearance.theme"), showing(world), scheme);
        return Promise.resolve({ message: msg, resultJson: goJSON({ key, id: t?.id ?? "", name: t?.name ?? "", scheme, previous: was }) });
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
          if (!t.user) throw new CommandError("invalid", `${goQuote(a.pair)} is a curated theme; copy it first (theme duplicate ${a.pair})`);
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
        return { message: `started thread ${label} to make the theme (no project)`, resultJson: out.resultJson };
      },
    }),
  ];
}

/** userThemeMiss: a curated theme says so; anything else is not one of the user's. */
function pairMiss(world: World, v: string): string {
  const t = byId(world, v);
  if (t && !t.user) return `${t.name} (${goQuote(v)}) is a curated theme; copy it first (theme duplicate ${v})`;
  return `no theme ${goQuote(v)} among yours (theme list marks them)`;
}
