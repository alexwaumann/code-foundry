/**
 * The user's own themes in the mock daemon: the themes directory as the EventService
 * theme source's snapshot and the theme.* verbs that write it (show, save, duplicate,
 * delete). Seeded with three: Ocean Dusk (dark, from Catppuccin Mocha, written by thread
 * s-1), Mocha, warmer (dark, from Catppuccin Mocha, three slots pinned) and Latte,
 * softer (light, from Catppuccin Latte, by s-3), plus a file that does not load.
 *
 * Controls (mock/server.ts): POST /__mock/themes/card?thread=s-1&theme=ocean-dusk[&apply=true]
 * (theme save run from that thread: the card and, when applied, the toast) and POST
 * /__mock/themes/recolour.
 *
 * The GUI's contrast reports: theme.report keeps the last report per
 * theme, keyed by the file's version (a hash of its JSON, as the daemon's
 * theme.File.Version); theme save waits up to 1.5 s for the report on the file it wrote
 * and prints it, and theme check prints the latest.
 */
import { createHash } from "node:crypto";
import type { MessageInitShape } from "@bufbuild/protobuf";
import type { UiContext } from "../src/gen/codefoundry/v1/command_pb";
import type { ThemeEventSchema, ThemeSnapshotSchema, UserThemeSchema } from "../src/gen/codefoundry/v1/theme_pb";
import { UiIntent_Notify_Level, type UiIntentSchema } from "../src/gen/codefoundry/v1/ui_pb";
import { themeById, themes as curated, type ThemeBase, type ThemeFile, type ThemeScheme } from "../src/themes";
import { parseThemeFile } from "../src/themes/slots";
import { readThemeFile } from "./themeFile";
import { CommandError } from "./errors";
import { Hub } from "./hub";
import { type CommandEntry, verb } from "./command";
import { goQuote } from "./invoke";
import { plural } from "./areas/lifecycleWords";
import type { World } from "./world";
import { isThemeSlot } from "./theme";
import type { Standing } from "./undos";

export type ThemeEventInit = MessageInitShape<typeof ThemeEventSchema>;
type SnapshotInit = MessageInitShape<typeof ThemeSnapshotSchema>;
type UserThemeInit = MessageInitShape<typeof UserThemeSchema>;
type IntentInit = MessageInitShape<typeof UiIntentSchema>;

const DIR = "/Users/dev/.code-foundry/themes";

/** usertheme.Change: what a thread's save changed in its scheme's slot, which its card's undo puts back. */
export interface ThemeChange {
  scheme: ThemeScheme;
  /** The theme the save left in the slot. */
  theme: string;
  /** Its colours as the save left them. */
  paint: string;
  /** What the slot showed before: another theme, or `theme` with `version`. */
  previous: string;
  version: string;
}

export interface MockUserTheme extends ThemeFile {
  from: string;
  createdBy: string;
}

function baseOf(id: string, edit: Partial<Omit<ThemeBase, "terminal">>): ThemeBase {
  const t = themeById.get(id);
  if (!t) throw new Error(`no curated theme ${id}`);
  return { ...t.base, ...edit, terminal: { ...t.base.terminal, ansi: [...t.base.terminal.ansi] } };
}

function seed(): MockUserTheme[] {
  return [
    {
      id: "ocean-dusk",
      name: "Ocean Dusk",
      scheme: "dark",
      source: "",
      from: "catppuccin-mocha",
      createdBy: "s-1",
      base: baseOf("catppuccin-mocha", {
        canvas: "#0b141c", surface: "#16232f", text: "#d7e3ea", accent: "#5fb3b3",
        success: "#8fc79a", warning: "#e8c07d", error: "#ec7f8a", info: "#7fb4e0", highlight: "#c3a6e8",
      }),
      overrides: { "--cf-sidebar-row-selected": "#1e2e3c" },
    },
    {
      id: "mocha-warmer",
      name: "Mocha, warmer",
      scheme: "dark",
      source: "",
      from: "catppuccin-mocha",
      createdBy: "",
      base: baseOf("catppuccin-mocha", { canvas: "#1a1614", surface: "#221d1b", text: "#e8dccb", accent: "#d9a066" }),
      overrides: { "--cf-accent-foreground": "#1a1614", "--cf-sidebar-row-selected": "#2c2522", "--syn-kw": "#e0a370" },
    },
    {
      id: "latte-softer",
      name: "Latte, softer",
      scheme: "light",
      source: "",
      from: "catppuccin-latte",
      createdBy: "s-3",
      base: baseOf("catppuccin-latte", { canvas: "#e9e4dc", surface: "#f6f1ea", accent: "#8c6bb1" }),
    },
  ];
}

const SEED_ISSUES = [{ file: "draft.json", message: 'base.accent: "#5fb3" is not #rrggbb' }];

/** The daemon's theme.ParseFile: the GUI's parseThemeFile in user mode, which it mirrors. */
function parse(text: string): MockUserTheme {
  // The daemon's ParseFile words a refusal (mock/themeFile.ts); what it takes, the GUI's parser reads.
  const { problem, file: v } = readThemeFile(text);
  if (problem) throw new CommandError("invalid", `the theme does not validate: ${problem}`);
  try {
    const { from = "", createdBy = "", ...file } = parseThemeFile(v, { user: true });
    return { ...file, from, createdBy };
  } catch (err) {
    throw new CommandError("invalid", `the theme does not validate: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** The file as the daemon writes it (theme.File's JSON names); `createdBy` is the name to give that key. */
function fileJson(t: MockUserTheme, createdBy = "createdBy"): Record<string, unknown> {
  const b = t.base;
  const term = b.terminal;
  return {
    id: t.id,
    name: t.name,
    scheme: t.scheme,
    ...(t.pair ? { pair: t.pair } : {}),
    ...(t.from ? { from: t.from } : {}),
    ...(t.createdBy ? { [createdBy]: t.createdBy } : {}),
    ...(t.source ? { source: t.source } : {}),
    // theme.Base's field order, link and the terminal's optional colours left out when empty.
    base: {
      canvas: b.canvas,
      surface: b.surface,
      text: b.text,
      accent: b.accent,
      success: b.success,
      warning: b.warning,
      error: b.error,
      info: b.info,
      highlight: b.highlight,
      ...(b.link ? { link: b.link } : {}),
      terminal: {
        foreground: term.foreground,
        ...(term.cursor ? { cursor: term.cursor } : {}),
        ...(term.cursorText ? { cursorText: term.cursorText } : {}),
        ...(term.selection ? { selection: term.selection } : {}),
        ansi: term.ansi,
      },
    },
    ...(t.overrides && Object.keys(t.overrides).length ? { overrides: t.overrides } : {}),
  };
}

/**
 * A theme sent in a request as the daemon reads it (theme.FromProto, then File.Marshal): its
 * JSON text, for readThemeFile's refusal (an absent ANSI list is null, as a nil slice marshals).
 */
export function protoThemeText(t: Partial<MessageInitShape<typeof UserThemeSchema>> | undefined): string {
  const b = t?.base;
  const term = b?.terminal;
  const f = fileJson({
    id: t?.id ?? "",
    name: t?.name ?? "",
    scheme: (t?.scheme ?? "") as ThemeScheme,
    pair: t?.pair ?? "",
    from: t?.from ?? "",
    createdBy: t?.createdBy ?? "",
    source: t?.source ?? "",
    base: {
      canvas: b?.canvas ?? "",
      surface: b?.surface ?? "",
      text: b?.text ?? "",
      accent: b?.accent ?? "",
      success: b?.success ?? "",
      warning: b?.warning ?? "",
      error: b?.error ?? "",
      info: b?.info ?? "",
      highlight: b?.highlight ?? "",
      link: b?.link ?? "",
      terminal: { foreground: term?.foreground ?? "", cursor: term?.cursor ?? "", cursorText: term?.cursorText ?? "", selection: term?.selection ?? "", ansi: [...(term?.ansi ?? [])] },
    },
    overrides: { ...(t?.overrides ?? {}) },
  });
  const base = f.base as { terminal: { ansi: string[] | null } };
  if (base.terminal.ansi?.length === 0) base.terminal.ansi = null;
  return JSON.stringify(f);
}

/** The file's version: a hash of what it holds, as the daemon's theme.File.Version. */
export function versionOf(t: MockUserTheme): string {
  // The daemon's versionForm, which keeps the name from before 1.0: encoding/json's MarshalIndent (two spaces, HTML characters escaped) and a newline.
  const goEscape = (j: string) => j.replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return createHash("sha256")
    .update(`${goEscape(JSON.stringify(fileJson(t, "created_by"), null, 2))}\n`)
    .digest("hex")
    .slice(0, 32);
}

/** What a theme paints with: a save that changes none of it repaints nothing. */
const paint = (t: MockUserTheme) => JSON.stringify({ scheme: t.scheme, base: t.base, overrides: t.overrides ?? {} });

/** A report the GUI published, as the daemon keeps it. */
interface MockReport {
  version: string;
  issues: { slot: string; against: string; label: string; ratio: number; required: number }[];
  stale: { slot: string; pinned: string; basis: string; derived: string }[];
}

const ratioText = (r: number) => (r < 2 ? `${(Math.floor(r * 100) / 100).toFixed(2)}:1` : `${(Math.floor(r * 10) / 10).toFixed(1)}:1`);
const short = (s: string) => s.replaceAll("--cf-", "");
const issueText = (i: MockReport["issues"][number]) => `${short(i.label || `${i.slot} on ${i.against}`)} ${ratioText(i.ratio)} (needs ${String(i.required)})`;

/** The report in words, as the daemon's ThemeCheck.lines: inline for save, one per line for check. */
/** Why a version was not checked (themeNotOpen, themeNotYet): no window to ask, or none reported in time. */
const NOT_OPEN = "the app is not open";
const NOT_YET = "the app has not reported on this version yet";
/** themeFromTheApp: a save from the app's editor waits for no report, the editor shows one. */
const FROM_APP = "saved from the app, whose editor shows it";

function reportLines(id: string, r: MockReport | string, full: boolean): string[] {
  if (r === FROM_APP) return ["contrast: shown in the Themes page's editor"];
  if (r === NOT_OPEN) return [`contrast: not checked (${r})`];
  if (typeof r === "string") return [`contrast: not checked yet (${r}; theme check ${id} in a moment)`];
  const n = r.issues.length;
  const plural = `${String(n)} ${n === 1 ? "issue" : "issues"}`;
  const out =
    n === 0
      ? ["contrast: ok"]
      : full
        ? [`contrast: ${plural}`, ...r.issues.map((i) => `  ${issueText(i)}`)]
        : [`contrast: ${plural} — ${[...r.issues.slice(0, 6).map(issueText), ...(n > 6 ? [`and ${String(n - 6)} more (theme check ${id} lists every one)`] : [])].join(", ")}`];
  const stale = r.stale.map((p) => `${short(p.slot)} (pinned ${p.pinned} when its rule gave ${p.basis}; it gives ${p.derived} now)`);
  return [...out, stale.length ? `stale pins: ${String(stale.length)} — ${stale.join(", ")}` : "stale pins: 0"];
}

/** A user theme as the theme events' (and a theme card's) UserTheme. */
function protoOf(t: MockUserTheme, path: string): UserThemeInit {
  return {
    id: t.id,
    name: t.name,
    scheme: t.scheme,
    pair: t.pair ?? "",
    from: t.from,
    createdBy: t.createdBy,
    source: t.source,
    base: { ...t.base, link: t.base.link ?? "", terminal: { foreground: t.base.terminal.foreground, cursor: t.base.terminal.cursor ?? "", cursorText: t.base.terminal.cursorText ?? "", selection: t.base.terminal.selection ?? "", ansi: [...t.base.terminal.ansi] } },
    overrides: { ...(t.overrides ?? {}) },
    path,
    version: versionOf(t),
  };
}

/** A report as theme.report takes it (internal/theme Report's JSON). */
export interface ThemeReport {
  id: string;
  version: string;
  issues: readonly { slot: string; against: string; label: string; ratio: number; required: number }[];
  stale: readonly { slot: string; pinned: string; basis: string; derived: string }[];
}

/** Report.Check (internal/theme/report.go): the first problem of a report, thrown as the daemon's InvalidArgument. */
function reportProblem(r: ThemeReport): void {
  const bad = (msg: string): never => {
    throw new CommandError("invalid", `bad theme report: theme ${goQuote(r.id)}: ${msg}`);
  };
  // ValidID: at most 64 bytes of lowercase words joined by dashes.
  if (r.id.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(r.id)) throw new CommandError("invalid", `bad theme report: ${goQuote(r.id)} is not a theme id`);
  if (!/^[0-9a-f]{1,64}$/.test(r.version)) bad(`version ${goQuote(r.version)} is not a file version (lowercase hex)`);
  if (r.issues.length > 1024) bad(`${String(r.issues.length)} issues (at most 1024)`);
  if (r.stale.length > 256) bad(`${String(r.stale.length)} stale pins (at most 256)`);
  const ratio = (v: number) => !Number.isNaN(v) && v >= 1 && v <= 21.01;
  r.issues.forEach((is, i) => {
    if (!isThemeSlot(is.slot) || !isThemeSlot(is.against)) bad(`issue ${String(i)}: ${goQuote(is.slot)} on ${goQuote(is.against)} is not a pair of slots`);
    if (Buffer.byteLength(is.label, "utf8") > 256 || /\p{Cc}/u.test(is.label)) bad(`issue ${String(i)}: the label is longer than 256 bytes or has control characters`);
    if (!ratio(is.ratio) || !ratio(is.required)) bad(`issue ${String(i)}: ${goFloat(is.ratio)} and ${goFloat(is.required)} are not both contrast ratios (1 to 21)`);
  });
  const hex = /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/;
  r.stale.forEach((p, i) => {
    if (!isThemeSlot(p.slot)) bad(`stale pin ${String(i)}: ${goQuote(p.slot)} is not a slot`);
    if (!hex.test(p.pinned) || !hex.test(p.basis) || !hex.test(p.derived)) bad(`stale pin ${String(i)} (${p.slot}): colors are lowercase #rrggbb or #rrggbbaa`);
  });
}

/** fmt's %v of a float64 (strconv 'g' with the shortest digits, exponent from 1e21 or below 1e-4). */
function goFloat(v: number): string {
  if (Number.isNaN(v)) return "NaN";
  if (!Number.isFinite(v)) return v > 0 ? "+Inf" : "-Inf";
  const abs = Math.abs(v);
  if (abs !== 0 && (abs < 1e-4 || abs >= 1e21)) return v.toExponential().replace(/e([+-])(\d)$/, "e$10$2");
  return String(v);
}

export class MockThemes {
  private user: MockUserTheme[] = seed();
  private issues = [...SEED_ISSUES];
  private version = 1;
  /** The GUI's contrast reports, by theme id (theme.report). */
  private reports = new Map<string, MockReport>();
  private reportWaiters = new Set<() => void>();
  /** Every publish of reports (theme.Reports.Next). */
  readonly reported = new Hub<null>();
  /** The versions each save replaced, newest first, at most 10 per theme (the daemon's .history). */
  private history = new Map<string, MockUserTheme[]>();
  /** The user themes deleted, each with its from (theme.Set's gone): a slot naming one falls back to it. */
  private gone = new Map<string, string>();

  constructor(
    private readonly deps: {
      publish: (ev: ThemeEventInit) => void;
      /** The settings the slots are, read and written (mock/settings.ts). */
      slot: (scheme: ThemeScheme) => string;
      setSlot: (scheme: ThemeScheme, id: string) => void;
      /** themeSchemeNote for a scheme's slot as the settings are now (theme.delete's "now" line). */
      slotNote?: (scheme: ThemeScheme) => string;
      /** theme.save: appends the card, with the undo of change when there is something to put back. */
      card?: (threadId: string, card: { theme: UserThemeInit; applied: boolean; previous: string; previousVersion: string; previousGone: boolean }, change?: ThemeChange) => void;
      /** Shows a toast in the window (UiIntent). */
      emit?: (intent: IntentInit) => void;
      /** The app windows open (Emitter.Windows): with none, a save waits for no contrast report. */
      windows?: () => number;
    },
  ) {}

  reset(): void {
    this.user = seed();
    this.issues = [...SEED_ISSUES];
    this.reports.clear();
    this.reportWaiters.clear();
    this.history.clear();
    this.gone.clear();
    this.changed();
  }

  /** theme.Set's user part: every user theme (by name) and the ones that went away. */
  themeSet(): { themes: { id: string; name: string; scheme: string; from: string }[]; gone: Map<string, string> } {
    return { themes: this.sorted().map((t) => ({ id: t.id, name: t.name, scheme: t.scheme, from: t.from })), gone: new Map(this.gone) };
  }

  /** The user's themes of a scheme, by name, as the settings' theme selects list them. */
  choices(scheme: ThemeScheme): { id: string; name: string }[] {
    return this.sorted()
      .filter((t) => t.scheme === scheme)
      .map((t) => ({ id: t.id, name: t.name }));
  }

  /** The user's themes by name, then id, as the daemon lists them. */
  private sorted(): MockUserTheme[] {
    return [...this.user].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.id.localeCompare(b.id));
  }

  snapshot(): SnapshotInit {
    return {
      curated: curated.map((t) => ({ id: t.id, name: t.name, scheme: t.scheme, pair: t.pair ?? "" })),
      user: this.sorted().map((t) => ({ ...protoOf(t, `${DIR}/${t.id}.json`), history: (this.history.get(t.id) ?? []).map(versionOf) })),
      issues: this.issues,
      dir: DIR,
      version: BigInt(this.version),
    };
  }

  event(): ThemeEventInit {
    return { snapshot: this.snapshot() };
  }

  /** theme.report: keeps each report, waking a save that waits for it. */
  publishReports(reports: readonly ThemeReport[]): void {
    for (const r of reports) reportProblem(r);
    for (const r of reports) {
      this.reports.set(r.id, {
        version: r.version,
        issues: r.issues.map((i) => ({ slot: i.slot, against: i.against, label: i.label, ratio: i.ratio, required: i.required })),
        stale: r.stale.map((p) => ({ slot: p.slot, pinned: p.pinned, basis: p.basis, derived: p.derived })),
      });
    }
    for (const w of [...this.reportWaiters]) w();
    this.reported.publish(null);
  }

  /** The last report on a theme, of whatever version. */
  report(id: string): MockReport | undefined {
    return this.reports.get(id);
  }

  /** Every theme as its file has it, the user's first. */
  files(): { file: MockUserTheme; user: boolean; path: string; history: string[] }[] {
    return [
      ...this.sorted().map((file) => ({ file, user: true, path: `${DIR}/${file.id}.json`, history: (this.history.get(file.id) ?? []).map(versionOf) })),
      ...curated.map((t) => ({ file: { ...t, from: "", createdBy: "" }, user: false, path: "", history: [] })),
    ];
  }

  /** The report on this version of t, waiting up to ms for it while a window is open; else why there is none. */
  private async reportOn(t: MockUserTheme, ms = 1500): Promise<MockReport | string> {
    const version = versionOf(t);
    const now = () => {
      const r = this.reports.get(t.id);
      return r?.version === version ? r : undefined;
    };
    const there = now();
    if (there) return there;
    if ((this.deps.windows?.() ?? 1) === 0) return NOT_OPEN;
    return new Promise((resolve) => {
      const done = (r: MockReport | string) => {
        clearTimeout(timer);
        this.reportWaiters.delete(check);
        resolve(r);
      };
      const check = () => {
        const r = now();
        if (r) done(r);
      };
      const timer = setTimeout(() => {
        done(NOT_YET);
      }, ms);
      this.reportWaiters.add(check);
    });
  }

  private changed(): void {
    this.version++;
    this.deps.publish(this.event());
  }

  private find(id: string): { file: MockUserTheme | ThemeFile; user: boolean } {
    const u = this.user.find((t) => t.id === id);
    if (u) return { file: u, user: true };
    const c = themeById.get(id);
    if (c && !c.user) return { file: c, user: false };
    throw new CommandError("notfound", `no such theme "${id}"`);
  }

  private save(t: MockUserTheme): { replaced: boolean; previousVersion: string } {
    if (curated.some((c) => c.id === t.id)) throw new CommandError("invalid", `"${t.id}" is a curated theme's id; save under another id (theme open ${t.id} makes a copy to edit)`);
    const was = this.user.find((u) => u.id === t.id);
    let previousVersion = "";
    if (was && versionOf(was) !== versionOf(t)) {
      // The replaced version is kept for a card's Undo (theme.restore).
      const kept = (this.history.get(t.id) ?? []).filter((h) => versionOf(h) !== versionOf(was));
      this.history.set(t.id, [was, ...kept].slice(0, 10));
      previousVersion = versionOf(was);
    }
    this.user = [...this.user.filter((u) => u.id !== t.id), t];
    this.changed();
    return { replaced: !!was, previousVersion };
  }

  private lines(t: MockUserTheme, replaced: boolean, contrast: string[]): string[] {
    const pinned = Object.keys(t.overrides ?? {}).length;
    const from = t.from ? `from: ${themeById.get(t.from)?.name ?? t.from} (${t.from})` : "from: nothing (made from scratch)";
    return [`${replaced ? "replaced" : "saved"} ${t.name} (${t.id}), a ${t.scheme} theme`, from, `pinned: ${String(pinned)} ${pinned === 1 ? "slot" : "slots"}`, ...contrast, `written to: ${DIR}/${t.id}.json (change it with theme save, not in place: an edit there adds no card)`];
  }

  /** The save's contrast check: from the app's editor none is waited for, as the daemon. */
  private async contrastOf(c: UiContext | undefined, t: MockUserTheme): Promise<MockReport | string> {
    if (!c?.activeView) return this.reportOn(t);
    const r = this.reports.get(t.id);
    return r?.version === versionOf(t) ? r : FROM_APP;
  }

  /**
   * What theme save does after the write when it runs from a thread, like the daemon's
   * showThemeCard: the card (applied when --apply, or when the slot already had it; what the
   * slot showed just before: another theme, or the version this save replaced, whose undo the
   * card offers: mock/themeUndo.ts) and, when the save changed what the slot shows (another
   * theme, or new colours: `was` is the file before), the "<name> applied to <scheme>" toast
   * with Edit, which a window on the Themes page skips.
   */
  private fromThread(threadId: string, t: MockUserTheme, apply: boolean, before: string, was: MockUserTheme | undefined, previousVersion: string): void {
    const applied = apply || before === t.id;
    const repaint = before !== t.id || !was || paint(was) !== paint(t);
    let previous = "";
    let version = "";
    if (applied && before && before !== t.id) previous = before;
    else if (applied && before === t.id && was && paint(was) !== paint(t)) [previous, version] = [t.id, previousVersion];
    const gone = previous !== "" && previous === t.id && !version;
    const change = previous && !gone ? { scheme: t.scheme, theme: t.id, paint: paint(t), previous, version } : undefined;
    this.deps.card?.(threadId, { theme: protoOf(t, ""), applied, previous, previousVersion: version, previousGone: gone }, change);
    if (!applied || !repaint) return;
    this.deps.emit?.({
      intent: {
        case: "notify",
        value: { level: UiIntent_Notify_Level.INFO, title: `${t.name} applied to ${t.scheme}`, unlessShowing: "themes", link: `theme-edit:${t.id}`, linkLabel: "Edit" },
      },
    });
  }

  /** The change of a save that moved id's slot off previous, as the save left it now; undefined for no theme id. */
  changeOf(id: string, previous: string): ThemeChange | undefined {
    const t = this.user.find((u) => u.id === id);
    return t && { scheme: t.scheme, theme: t.id, paint: paint(t), previous, version: "" };
  }

  /** The name of a theme, the id for one that is none. */
  private nameOf(id: string): string {
    return this.user.find((u) => u.id === id)?.name ?? themeById.get(id)?.name ?? id;
  }

  /** usertheme.Snapshot.Stands: where the slot and the themes stand beside c. */
  undoStands(c: ThemeChange): Standing {
    const slot = this.deps.slot(c.scheme);
    const own = c.previous === c.theme;
    const cur = this.user.find((u) => u.id === c.theme);
    const name = this.nameOf(c.theme);
    if (own && cur && slot === c.theme && versionOf(cur) === c.version) return { stands: "as-before", why: `${name} has its previous colors again` };
    if (!own && slot === c.previous) return { stands: "as-before", why: `the ${c.scheme} theme is ${this.nameOf(c.previous)} again` };
    // A file that is there but does not load is not gone: a fix brings it back.
    const broken = (id: string) => this.issues.find((is) => is.file.toLowerCase() === `${id}.json`.toLowerCase());
    const bad = (id: string): Standing | undefined => {
      const is = broken(id);
      return is && { stands: "moved", why: `${id} does not load now: ${is.message}` };
    };
    if (!cur) return bad(c.theme) ?? { stands: "gone", why: `${c.theme} was deleted` };
    if (slot !== c.theme) return { stands: "moved", why: `the ${c.scheme} theme is ${this.nameOf(slot)} now` };
    if (paint(cur) !== c.paint) return { stands: "moved", why: `the colors of ${name} changed since` };
    if (own && !(this.history.get(c.theme) ?? []).some((h) => versionOf(h) === c.version)) return { stands: "gone", why: `the previous colors of ${name} are no longer kept` };
    if (!own && !this.user.some((u) => u.id === c.previous) && !curated.some((t) => t.id === c.previous)) return bad(c.previous) ?? { stands: "gone", why: `${this.nameOf(c.previous)} was deleted` };
    return { stands: "as-left", why: "" };
  }

  /** usertheme.Store.PutBack: c back, only while it stands as the save left it. */
  putBack(c: ThemeChange): { done: string[]; refused: { part: string; code: string; error: string }[] } {
    const s = this.undoStands(c);
    if (s.stands === "as-before") return { done: [c.theme], refused: [] };
    if (s.stands !== "as-left") return { done: [], refused: [{ part: c.theme, code: s.stands === "moved" ? "changed" : "not-found", error: s.why }] };
    if (c.previous !== c.theme) this.deps.setSlot(c.scheme, c.previous);
    else {
      const kept = (this.history.get(c.theme) ?? []).find((h) => versionOf(h) === c.version);
      if (kept) this.save({ ...kept });
    }
    return { done: [c.theme], refused: [] };
  }

  /**
   * POST /__mock/themes/card?thread=&theme=[&apply=true]: theme save of one of the user's
   * themes run from that thread (the file unchanged), as the model's save would be.
   */
  card(q: URLSearchParams): { ok: true } {
    const threadId = q.get("thread") ?? "";
    const u = this.user.find((t) => t.id === q.get("theme"));
    if (!threadId || !u) throw new Error("want thread=<id>&theme=<one of the user's themes>");
    const before = this.deps.slot(u.scheme);
    const apply = q.get("apply") === "true";
    if (apply) this.deps.setSlot(u.scheme, u.id);
    // The file unchanged: a repaint only when the slot moves onto it.
    this.fromThread(threadId, u, apply, before, u, "");
    return { ok: true };
  }

  /**
   * POST /__mock/themes/recolour?thread=&theme=&accent=#rrggbb: theme save from that
   * thread of the theme with a new accent, as a model's refinement of the theme in use.
   */
  recolour(q: URLSearchParams): { ok: true } {
    const threadId = q.get("thread") ?? "";
    const u = this.user.find((t) => t.id === q.get("theme"));
    const accent = q.get("accent") ?? "";
    if (!threadId || !u || !/^#[0-9a-f]{6}$/.test(accent)) throw new Error("want thread=<id>&theme=<one of the user's themes>&accent=#rrggbb");
    const before = this.deps.slot(u.scheme);
    const t: MockUserTheme = { ...u, base: { ...u.base, accent } };
    const { previousVersion } = this.save(t);
    this.fromThread(threadId, t, false, before, u, previousVersion);
    return { ok: true };
  }

  /** One of the user's themes as a theme card's UserTheme (no path), or undefined. */
  cardOf(id: string): UserThemeInit | undefined {
    const t = this.userTheme(id);
    return t && protoOf(t, "");
  }

  /** One of the user's themes, or undefined. */
  userTheme(id: string): MockUserTheme | undefined {
    return this.user.find((t) => t.id === id);
  }

  /** Whether id is one of the user's themes (theme.open's check). */
  isUser(id: string): boolean {
    return this.user.some((u) => u.id === id);
  }

  /** ThemeSaved: the theme with the app's check of it, as theme.list has it now. */
  private async savedJson(world: World, id: string, replaced: boolean, applied = false): Promise<string> {
    const { themes } = (await world.operationResult("theme.list", { theme: id })) as { themes: unknown[] };
    return JSON.stringify({ theme: themes[0], replaced, ...(applied ? { applied } : {}) });
  }

  /** The file theme.list <theme> prints, and for one of the user's the app's check of it (its warnings). */
  async fileOf(id: string): Promise<{ text: string; warnings: string[] }> {
    const { file, user } = this.find(id);
    const json = user ? fileJson(file as MockUserTheme) : { id: file.id, name: file.name, scheme: file.scheme, ...(file.pair ? { pair: file.pair } : {}), source: file.source, base: file.base, ...(file.overrides ? { overrides: file.overrides } : {}) };
    const warnings = user ? reportLines(file.id, await this.reportOn(file as MockUserTheme), true) : [];
    return { text: JSON.stringify(json, null, 2), warnings };
  }

  /** Duplicate (theme.open of a curated theme, or with --copy): a copy among the user's, "<id>-copy", from the original. */
  duplicate(c: UiContext | undefined, id: string): MockUserTheme {
    const { file } = this.find(id);
    const taken = (x: string) => this.user.some((u) => u.id === x) || curated.some((t) => t.id === x);
    const baseId = `${file.id}-copy`;
    let copy = baseId;
    let n = 1;
    while (taken(copy)) copy = `${baseId}-${String(++n)}`;
    const t: MockUserTheme = {
      id: copy,
      name: `${file.name} copy${n > 1 ? ` ${String(n)}` : ""}`,
      scheme: file.scheme,
      // No pair: the original's pair is the original's.
      source: file.source,
      base: { ...file.base, terminal: { ...file.base.terminal, ansi: [...file.base.terminal.ansi] } },
      ...(file.overrides ? { overrides: { ...file.overrides } } : {}),
      from: file.id,
      createdBy: c?.activeView ? "" : (c?.activeThreadId ?? ""),
    };
    this.save(t);
    return t;
  }

  commands(world: World): CommandEntry[] {
    const thread = (c: UiContext | undefined) => (c?.activeView ? "" : (c?.activeThreadId ?? ""));
    const userIds = () => this.sorted().map((t) => t.id);
    // userThemeMiss: a curated theme says so; anything else is not one of the user's.
    const userThemeMiss = (v: string) => {
      const c = curated.find((t) => t.id === v);
      return c ? `${c.name} (${goQuote(v)}) is a curated theme; theme open ${v} copies it to edit` : `no theme ${goQuote(v)} among yours (theme list marks them)`;
    };
    return [
      verb("theme.save", {
        run: async (c, a) => {
          // themeInput: --file or --data, exactly one. The mock has no files to read, so a --file is one that is not there.
          if (a.file && a.data) throw new CommandError("invalid", "give --file or --data, not both");
          if (!a.file && !a.data) throw new CommandError("invalid", "give the theme file: --file <path>, or --data - to read it from stdin");
          if (a.file) throw new CommandError("invalid", `stat ${a.file}: no such file or directory`);
          const t = parse(a.data ?? "");
          const by = thread(c);
          const before = this.deps.slot(t.scheme);
          const was = this.user.find((u) => u.id === t.id);
          if (was && by && was.createdBy !== by && a.replace !== "true") {
            const maker = was.createdBy ? `made by thread ${was.createdBy}` : "one the user made";
            throw new CommandError(
              "invalid",
              `${was.name} (${was.id}) is a theme this thread did not make (${maker}): save under another id, or pass --replace once the user asked to change that theme (the version it replaces is kept for Undo)`,
            );
          }
          if (was && was.scheme !== t.scheme && this.deps.slot(was.scheme) === was.id) {
            throw new CommandError("invalid", `${was.id} is your ${was.scheme} theme; a ${t.scheme} theme needs another id (or first put the ${was.scheme} slot on another theme: theme set <id>)`);
          }
          if (by) t.createdBy = was ? was.createdBy : by;
          const { replaced, previousVersion } = this.save(t);
          let applied = "";
          const after: string[] = [];
          if (a.apply === "true") {
            this.deps.setSlot(t.scheme, t.id);
            applied = `appearance.theme_${t.scheme}`;
            after.push(`applied: ${t.scheme} theme = ${t.name} (${t.id})${this.deps.slotNote?.(t.scheme) ?? ""}`);
          }
          if (by) this.fromThread(by, t, a.apply === "true", before, was, previousVersion);
          const contrast = await this.contrastOf(c, t);
          const lines = [...this.lines(t, replaced, reportLines(t.id, contrast, false)), ...after];
          return { message: lines.join("\n"), resultJson: await this.savedJson(world, t.id, replaced, applied !== "") };
        },
      }),
      verb("theme.report", {
        // commands_theme_report.go: JSON's null and missing lists are empty, as Go reads them.
        run: (_c, a) => {
          let reps: unknown;
          try {
            reps = JSON.parse(a.reports ?? "");
          } catch {
            reps = undefined;
          }
          if (reps !== null && !Array.isArray(reps)) throw new CommandError("invalid", 'reports: want a JSON list of {"id", "version", "issues", "stale"}');
          const list = ((reps ?? []) as Partial<ThemeReport>[]).map((r) => ({ id: r.id ?? "", version: r.version ?? "", issues: r.issues ?? [], stale: r.stale ?? [] }));
          this.publishReports(list);
          return Promise.resolve({ message: `kept ${plural(list.length, "report")}`, resultJson: "" });
        },
      }),
      verb("theme.restore", {
        enums: { theme: { values: userIds, miss: (v) => userThemeMiss(v) } },
        run: async (c, a) => {
          // usertheme.Restore: a version that is no version file's name is none of the theme's.
          if (!/^[0-9a-f]{32}$/.test(a.version ?? "")) throw new CommandError("notfound", `no such theme: no version ${goQuote(a.version ?? "")} of ${goQuote(a.theme ?? "")}`);
          const kept = (this.history.get(a.theme ?? "") ?? []).find((h) => versionOf(h) === a.version);
          if (!kept) throw new CommandError("notfound", `the version of "${a.theme ?? ""}" from before is no longer kept (only the last 10 are)`);
          const { replaced } = this.save({ ...kept });
          const contrast = await this.contrastOf(c, kept);
          const lines = this.lines(kept, replaced, reportLines(kept.id, contrast, false));
          lines[0] = `restored ${kept.name} (${kept.id}) to an earlier version`;
          return { message: lines.join("\n"), resultJson: await this.savedJson(world, kept.id, replaced) };
        },
      }),
      verb("theme.delete", {
        // DynamicConfirm and ConfirmIf: only a theme or a file that did not load asks.
        confirmIf: (_c, a) => this.issueOf(a) !== undefined || this.user.some((u) => u.id === a.theme),
        confirm: (_c, a) => {
          const issue = this.issueOf(a);
          if (issue) return [`Delete the file ${issue.file} from the themes directory?`, `It did not load: ${issue.message.replace(/\.$/, "")}. This cannot be undone.`];
          const t = this.user.find((u) => u.id === a.theme);
          if (!t) return [`Delete the theme “${a.theme ?? ""}”?`, "This cannot be undone."];
          let detail = "This cannot be undone.";
          if (this.deps.slot(t.scheme) === t.id) detail += ` It is your ${t.scheme} theme; “${this.fallbackOf(t).name}” takes its place.`;
          return [`Delete the theme “${t.name}”?`, detail];
        },
        run: (_c, a) => {
          if (a.theme && a.file) throw new CommandError("invalid", "give a theme id or --file, not both");
          if (!a.theme && !a.file) throw new CommandError("invalid", "give one of your themes' ids, or --file <name> for a file that did not load");
          const issue = this.issueOf(a);
          if (issue) {
            this.issues = this.issues.filter((i) => i.file !== issue.file);
            this.changed();
            return Promise.resolve({ message: `deleted the file ${issue.file} (it did not load: ${issue.message})`, resultJson: JSON.stringify({ file: issue.file }) });
          }
          if (a.file) throw new CommandError("invalid", `no file ${goQuote(a.file)} among those that did not load (theme list names them)`);
          const id = a.theme ?? "";
          if (curated.some((t) => t.id === id)) throw new CommandError("invalid", `${goQuote(id)} is a curated theme; only your own themes can be deleted`);
          const t = this.user.find((u) => u.id === id);
          if (!t) throw new CommandError("invalid", `no theme ${goQuote(id)} among yours (theme list marks them)`);
          const lines = [`deleted ${t.name} (${t.id})`];
          let replacedBy = "";
          if (this.deps.slot(t.scheme) === t.id) {
            const next = this.fallbackOf(t);
            this.deps.setSlot(t.scheme, next.id);
            replacedBy = next.id;
            lines.push(`now ${t.scheme} theme = ${next.name} (${next.id})${this.deps.slotNote?.(t.scheme) ?? ""}`);
          }
          this.user = this.user.filter((u) => u.id !== id);
          this.gone.set(id, t.from);
          this.history.delete(id);
          this.changed();
          return Promise.resolve({ message: lines.join("\n"), resultJson: JSON.stringify({ id: t.id, ...(replacedBy ? { replacedBy } : {}) }) });
        },
      }),
    ];
  }

  /** The file that did not load a delete names: --file, or the id of its name. */
  private issueOf(a: Record<string, string | undefined>): { file: string; message: string } | undefined {
    if (a.file) return this.issues.find((i) => i.file === a.file);
    if (a.theme && !this.user.some((u) => u.id === a.theme)) return this.issues.find((i) => i.file.toLowerCase() === `${a.theme ?? ""}.json`);
    return undefined;
  }

  /** What a slot naming t shows once t is deleted: its from when that is a theme of its scheme, else the default. */
  private fallbackOf(t: MockUserTheme): { id: string; name: string } {
    const from = this.user.find((u) => u.id === t.from && u.id !== t.id) ?? curated.find((c) => c.id === t.from);
    if (from && from.scheme === t.scheme) return { id: from.id, name: from.name };
    const def = curated.find((c) => c.scheme === t.scheme);
    return { id: def?.id ?? "", name: def?.name ?? "" };
  }

}
