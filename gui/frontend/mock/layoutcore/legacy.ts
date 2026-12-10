/**
 * legacy.go, legacy_panel.go and legacy_window.go: the first-load import of the classic
 * window's side panels and bottom terminals into each thread's remembered set, and the thread
 * tabs an old window opened before it.
 */
import { detach, focusedTab, forget, identify, isLinked, LayoutError, panes, refocus, threadState, tryIdentify, type Quick, type RememberedTab, type Space, type State, type Tab } from "./model";
import { TERMINAL_PARAM } from "./ops";
import { Tx, type IdSource } from "./tx";

export interface LegacyThread {
  id: string;
  archived?: boolean;
}

export interface LegacyTerminal {
  id: string;
  labels: Record<string, string>;
  /** Milliseconds since the epoch. */
  startedAt: number;
  exited?: boolean;
}

export interface LegacyInput {
  panel: string;
  bottom: string;
  threads: LegacyThread[];
  terminals: LegacyTerminal[];
  /** Registered project ids; undefined: not checked. */
  projects?: Set<string>;
  /** Installed plugin surfaces as tab kinds; undefined: not checked. */
  surfaces?: Set<string>;
  windowTabs?: string[];
}

export interface LegacyThreadResult {
  thread: string;
  tabs: string[];
  quick: string;
}

export interface LegacyResult {
  threads: LegacyThreadResult[];
  quick: Record<string, string>;
  folded: Tab[];
  removed: Tab[];
  dropped: string[];
}

const LEGACY_KINDS: Record<string, string> = { files: "file", diff: "diff", pullrequest: "pullrequest", mcp: "mcp", gallery: "gallery", ember: "ember.board" };

function gone(inp: LegacyInput, tb: Tab): string {
  const p = tb.params?.project ?? "";
  if (tb.kind === "diff" && inp.projects && p && !inp.projects.has(p)) return `project ${p} is not registered`;
  if (tb.kind.startsWith("plugin.") && inp.surfaces && !inp.surfaces.has(tb.kind)) return `no installed plugin offers ${tb.kind}`;
  return "";
}

// termlabel's helpers.
const isShell = (l: Record<string, string>): boolean => l.kind === "shell";
const isPanel = (l: Record<string, string>): boolean => l.kind === "shell" || l.kind === "action" || l.kind === "setup";
const isQuick = (l: Record<string, string>): boolean => isShell(l) && !!l.thread && l.slot === "quick";

const cmpStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** ImportLegacy: the first-load import on st; the new state in normal form and what it did. */
export function importLegacy(st: State, inp: LegacyInput, ids: IdSource): { state: State; result: LegacyResult } {
  const t = new Tx(structuredClone(st), ids);
  t.primeIds(); // before any tab leaves the tree, so no new id repeats a folded tab's
  const res: LegacyResult = { threads: [], quick: {}, folded: [], removed: [], dropped: [] };
  const live = new Set(inp.threads.filter((th) => th.id && !th.archived).map((th) => th.id));
  const terms = [...inp.terminals].sort((a, b) => a.startedAt - b.startedAt || cmpStr(a.id, b.id));
  const exists = new Set(terms.map((tm) => tm.id));
  closeWindowTabs(t, inp.windowTabs ?? [], res);
  const folded = foldAutomatic(t, live, exists, res);
  const panels = readPanel(inp.panel);
  const bottom = readBottom(inp.bottom);
  for (const id of [...live].sort()) {
    const r = importThread(t, id, panels[`thread:${id}`], bottom[`thread:${id}`], folded.get(id) ?? [], terms, (tb) => gone(inp, tb), res);
    if (r.tabs.length > 0 || r.quick) res.threads.push(r);
  }
  for (const key of Object.keys(panels)) {
    if (key.startsWith("thread:") && !live.has(key.slice(7))) res.dropped.push(`thread ${key.slice(7)} is archived or gone: its side panel is dropped`);
  }
  res.dropped.sort(cmpStr);
  t.finish();
  return { state: t.st, result: res };
}

function arranged(sp: Space, window: readonly string[]): boolean {
  return panes(sp.root).some((p) => (p.tabs ?? []).some((tb) => tb.kind === "thread" && !window.includes(tb.id)));
}

function foldAutomatic(t: Tx, live: Set<string>, exists: Set<string>, res: LegacyResult): Map<string, Tab[]> {
  const folded = new Map<string, Tab[]>();
  for (const sp of t.st.spaces) {
    if (arranged(sp, [])) continue;
    for (const p of panes(sp.root)) {
      for (const tb of [...(p.tabs ?? [])]) {
        const linked = isLinked(tb) && t.spaceOf(tb.thread) === sp.id;
        const free = tb.kind === "terminal" && !tb.thread;
        if (!linked && !free) continue;
        detach(sp, p, tb.id);
        forget(sp, tb.id);
        if (free) res.removed.push(tb);
        else if (!live.has(tb.thread ?? "")) res.dropped.push(`tab ${tb.id}: thread ${tb.thread ?? ""} is archived or gone`);
        else if (tb.kind === "terminal" && !exists.has(tb.params?.[TERMINAL_PARAM] ?? "")) res.dropped.push(`tab ${tb.id}: terminal ${tb.params?.[TERMINAL_PARAM] ?? ""} is gone`);
        else {
          folded.set(tb.thread ?? "", [...(folded.get(tb.thread ?? "") ?? []), tb]);
          res.folded.push(tb);
        }
      }
    }
  }
  return folded;
}

function closeWindowTabs(t: Tx, window: string[], res: LegacyResult): void {
  if (window.length === 0) return;
  for (const sp of t.st.spaces) {
    if (arranged(sp, window)) continue;
    let wasFocused = false;
    for (const p of panes(sp.root)) {
      for (const tb of [...(p.tabs ?? [])]) {
        if (tb.kind !== "thread") continue;
        wasFocused = wasFocused || focusedTab(sp) === tb.id;
        detach(sp, p, tb.id);
        forget(sp, tb.id);
        res.removed.push(tb);
      }
    }
    if (wasFocused) refocus(sp);
  }
}

function importThread(t: Tx, id: string, panel: PanelEntry | undefined, bottom: BottomEntry | undefined, folded: Tab[], terms: LegacyTerminal[], isGone: (tb: Tab) => string, res: LegacyResult): LegacyThreadResult {
  const r: LegacyThreadResult = { thread: id, tabs: [], quick: "" };
  const sp = t.st.spaces.find((s) => s.id === t.spaceOf(id));
  const recs: RememberedTab[] = [];
  const have = new Set<string>();
  for (const rt of t.st.threads?.[id]?.remembered?.tabs ?? []) {
    const k = tryIdentify(rt.tab);
    if (k) have.add(k.key);
  }
  const add = (tb: Tab, active: boolean, what: string): void => {
    let k: ReturnType<typeof identify>;
    try {
      k = identify(tb);
    } catch (e) {
      res.dropped.push(`thread ${id}: ${what}: ${e instanceof LayoutError ? e.message : String(e)}`);
      return;
    }
    const why = isGone(tb);
    if (why) {
      res.dropped.push(`thread ${id}: ${what}: ${why}`);
      return;
    }
    if (have.has(k.key) || (sp && t.sameTab(sp, k.kind, k.key, ""))) return;
    have.add(k.key);
    tb.key = k.key;
    if (!k.kind.renameable) delete tb.name;
    if (!tb.id) tb.id = t.newID("t-");
    const rec: RememberedTab = { tab: tb, pane: "", index: 0 };
    if (active) rec.active = true;
    recs.push(rec);
    r.tabs.push(tb.id);
  };
  if (panel) {
    panel.groups.forEach((g, gi) => {
      for (const pt of g.tabs) {
        const kind = pt.kind.startsWith("plugin.") ? pt.kind : (LEGACY_KINDS[pt.kind] ?? "");
        if (!kind) {
          res.dropped.push(`thread ${id}: side panel tab ${pt.id}: no ${JSON.stringify(pt.kind)} surface in the shell`);
          continue;
        }
        const tb: Tab = { id: "", kind, thread: id };
        if (Object.keys(pt.params).length > 0) tb.params = { ...pt.params };
        if (pt.title) tb.title = pt.title;
        const active = gi === panel.focused && g.active !== null && g.active === pt.id;
        add(tb, active, `side panel tab ${pt.id}`);
      }
    });
  }
  const termTabs = new Map<string, Tab>();
  for (const tb of folded) {
    if (tb.kind === "terminal") {
      termTabs.set(tb.params?.[TERMINAL_PARAM] ?? "", tb);
      continue;
    }
    add(tb, false, `tab ${tb.id}`);
  }
  const mine = terms.filter((tm) => tm.labels.thread === id && isPanel(tm.labels));
  let hasQuick = mine.some((tm) => isQuick(tm.labels) && !tm.exited);
  const shown = (term: string): boolean => {
    for (const s of t.st.spaces) for (const p of panes(s.root)) for (const tb of p.tabs ?? []) if (tb.kind === "terminal" && tb.params?.[TERMINAL_PARAM] === term) return true;
    return have.has(`term:${term}`);
  };
  if (!hasQuick) {
    for (const tm of mine) {
      if (isShell(tm.labels) && !tm.exited && !shown(tm.id)) {
        r.quick = tm.id;
        hasQuick = true;
        res.quick[id] = tm.id;
        termTabs.delete(tm.id);
        break;
      }
    }
  }
  for (const tm of mine) {
    if (tm.id === r.quick || isQuick(tm.labels)) continue;
    let tb = termTabs.get(tm.id);
    termTabs.delete(tm.id);
    tb ??= { id: "", kind: "terminal", thread: id, params: { [TERMINAL_PARAM]: tm.id } };
    add(tb, false, `terminal ${tm.id}`);
  }
  for (const tb of folded) {
    if (tb.kind === "terminal" && termTabs.get(tb.params?.[TERMINAL_PARAM] ?? "") === tb) add(tb, false, `tab ${tb.id}`);
  }
  if (recs.length > 0) {
    const ts = threadState(t.st, id);
    ts.remembered ??= { tabs: [] };
    ts.remembered.tabs.push(...recs);
  }
  if (bottom && !t.st.threads?.[id]?.quick) {
    const qk: Quick = { open: bottom.open && hasQuick };
    if (bottom.height) qk.height = bottom.height;
    if (qk.open || qk.height) threadState(t.st, id).quick = qk;
  }
  return r;
}

// ---- bottom ----

interface BottomEntry {
  open: boolean;
  height: number;
}

function readBottom(raw: string): Record<string, BottomEntry> {
  const out: Record<string, BottomEntry> = {};
  let env: unknown;
  try {
    env = raw ? JSON.parse(raw) : undefined;
  } catch {
    return out;
  }
  if (!env || typeof env !== "object") return out;
  const e = env as { version?: unknown; state?: { byKey?: unknown } };
  if (typeof e.version === "number" && e.version !== 1) return out;
  const byKey = e.state && typeof e.state === "object" ? e.state.byKey : undefined;
  if (!byKey || typeof byKey !== "object" || Array.isArray(byKey)) return out;
  for (const [key, v] of Object.entries(byKey as Record<string, unknown>)) {
    if (!v || typeof v !== "object" || Array.isArray(v)) continue;
    const rec = v as Record<string, unknown>;
    const h = rec.height;
    out[key] = { open: rec.open === true, height: typeof h === "number" && h > 0 && h < 1e6 ? h : 0 };
  }
  return out;
}

// ---- legacy_panel.go ----

const PANEL_VERSION = 6;

interface PanelTab {
  id: string;
  kind: string;
  title: string;
  params: Record<string, string>;
}

interface PanelGroup {
  tabs: PanelTab[];
  active: string | null;
  pickFrom?: string | null;
}

interface PanelEntry {
  open: boolean;
  groups: PanelGroup[];
  width?: number;
  expanded?: boolean;
  ratio?: number;
  focused: number;
}

type Json = Record<string, unknown>;

const isObj = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);

/** readPanel: a stored side panel value of any version as version 6 entries by key, repaired. */
export function readPanel(raw: string): Record<string, PanelEntry> {
  let stored: unknown;
  try {
    stored = raw ? JSON.parse(raw) : undefined;
  } catch {
    return {};
  }
  if (stored === undefined) return {};
  const env = isObj(stored) ? stored : {};
  const state = isObj(env.state) ? env.state : {};
  let byKey: unknown = state.byKey;
  const version = env.version;
  if (typeof version !== "number" || version >= PANEL_VERSION) return sanitizePanel(byKey);
  if (version < 3) byKey = panelV2(byKey, version < 2);
  const steps: [number, (m: Record<string, PanelEntry>) => Record<string, PanelEntry>][] = [
    [4, panelV3],
    [5, panelV4],
    [6, panelV5],
  ];
  for (const [to, migrate] of steps) if (version < to) byKey = panelAny(migrate(sanitizePanel(byKey)));
  return sanitizePanel(byKey);
}

export function panelAny(entries: Record<string, PanelEntry>): unknown {
  const out: Json = {};
  for (const [k, e] of Object.entries(entries)) {
    const rec: Json = {
      open: e.open,
      groups: e.groups.map((g) => {
        const gr: Json = { tabs: g.tabs.map((t) => ({ id: t.id, kind: t.kind, title: t.title, params: { ...t.params } })), activeTabId: g.active };
        if (g.pickFrom != null) gr.pickFrom = g.pickFrom;
        return gr;
      }),
    };
    if (e.width !== undefined) rec.width = e.width;
    if (e.expanded) rec.expanded = true;
    if (e.ratio !== undefined) rec.ratio = e.ratio;
    if (e.focused) rec.focused = e.focused;
    out[k] = rec;
  }
  return out;
}

function panelV2(byKey: unknown, rename: boolean): unknown {
  const out: Json = {};
  if (!isObj(byKey)) return out;
  for (const [key, v] of Object.entries(byKey)) {
    if (!isObj(v)) continue;
    const tabs: Json[] = [];
    const ids = new Map<string, string>();
    for (const x of Array.isArray(v.tabs) ? v.tabs : []) {
      let tb = sanitizePanelTab(x);
      if (!tb) continue;
      if (rename && "repo" in tb.params) {
        const params: Record<string, string> = {};
        for (const [k, p] of Object.entries(tb.params)) if (k !== "repo") params[k] = p;
        params.project = tb.params.repo;
        const next: PanelTab = { id: panelTabId(tb.kind, params), kind: tb.kind, title: tb.title, params };
        ids.set(tb.id, next.id);
        tb = next;
      }
      tabs.push({ id: tb.id, kind: tb.kind, title: tb.title, params: { ...tb.params } });
    }
    const moved = (x: unknown): unknown => (typeof x === "string" && ids.get(x) ? ids.get(x) : x);
    const group: Json = { tabs, activeTabId: moved(v.activeTabId) };
    if ("pickFrom" in v) group.pickFrom = moved(v.pickFrom);
    const e: Json = {};
    for (const [k, x] of Object.entries(v)) if (k !== "tabs" && k !== "activeTabId" && k !== "pickFrom") e[k] = x;
    e.groups = [group];
    out[key] = e;
  }
  return out;
}

function sanitizePanel(byKey: unknown): Record<string, PanelEntry> {
  const out: Record<string, PanelEntry> = {};
  if (!isObj(byKey)) return out;
  for (const [key, v] of Object.entries(byKey)) {
    if (!isObj(v)) continue;
    let raw: unknown[] = Array.isArray(v.groups) ? v.groups : [];
    if (raw.length === 0) raw = [{ tabs: v.tabs, activeTabId: v.activeTabId, pickFrom: v.pickFrom }];
    if (raw.length > 2) raw = raw.slice(0, 2);
    let groups = raw.map(sanitizePanelGroup);
    if (groups.length === 2 && groups[0]?.tabs.length === 0 && groups[1]?.tabs.length === 0) groups = groups.slice(0, 1);
    const e: PanelEntry = { open: v.open === true, groups, focused: 0 };
    if (typeof v.width === "number" && Number.isFinite(v.width)) e.width = v.width;
    e.expanded = v.expanded === true;
    if (typeof v.ratio === "number" && v.ratio >= 0.2 && v.ratio <= 0.8) e.ratio = v.ratio;
    if (v.focused === 1 && groups.length > 1) e.focused = 1;
    out[key] = e;
  }
  return out;
}

function sanitizePanelGroup(v: unknown): PanelGroup {
  const g: PanelGroup = { tabs: [], active: null };
  if (!isObj(v)) return g;
  for (const x of Array.isArray(v.tabs) ? v.tabs : []) {
    const tb = sanitizePanelTab(x);
    if (tb) g.tabs.push(tb);
  }
  const has = (x: unknown): x is string => typeof x === "string" && g.tabs.some((t) => t.id === x);
  if (has(v.activeTabId)) g.active = v.activeTabId;
  else if (has(v.pickFrom)) g.pickFrom = v.pickFrom;
  return g;
}

function sanitizePanelTab(v: unknown): PanelTab | null {
  if (!isObj(v)) return null;
  const { id, kind, title, params } = v;
  if (typeof id !== "string" || typeof kind !== "string" || typeof title !== "string" || !isObj(params)) return null;
  const out: PanelTab = { id, kind, title, params: {} };
  for (const [k, x] of Object.entries(params)) if (typeof x === "string") out.params[k] = x;
  return out;
}

function panelTabId(kind: string, params: Record<string, string>): string {
  const keys = Object.keys(params).sort(cmpStr);
  if (keys.length === 0) return kind;
  return `${kind}?${keys.map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(params[k] ?? "")}`).join("&")}`;
}

function rewritePanelTabs(byKey: Record<string, PanelEntry>, rewrite: (t: PanelTab) => PanelTab | null): Record<string, PanelEntry> {
  const out: Record<string, PanelEntry> = {};
  for (const [key, e] of Object.entries(byKey)) {
    const seen = new Set<string>();
    const groups: PanelGroup[] = e.groups.map((g) => {
      const ids = new Map<string, string>();
      const tabs: PanelTab[] = [];
      for (const t of g.tabs) {
        const next = rewrite(t);
        if (!next) continue;
        if (!seen.has(next.id)) {
          seen.add(next.id);
          tabs.push(next);
        }
        if (tabs.some((x) => x.id === next.id)) ids.set(t.id, next.id);
      }
      const moved = (p: string | null | undefined): string | null => (p == null ? null : (ids.get(p) ?? null));
      const pickFrom = moved(g.pickFrom);
      let active = moved(g.active);
      if (g.active === null && pickFrom !== null) return { tabs, active: null, pickFrom };
      if (active === null && tabs.length > 0) active = tabs[0]?.id ?? null;
      return { tabs, active };
    });
    const emptied = groups.some((g, gi) => g.tabs.length === 0 && (e.groups[gi]?.tabs.length ?? 0) > 0);
    const next: PanelEntry = { ...e };
    if (groups.length > 1 && emptied) {
      const kept = groups.find((g) => g.tabs.length > 0) ?? { tabs: [], active: null };
      next.groups = [kept];
      next.focused = 0;
      delete next.ratio;
    } else next.groups = groups;
    out[key] = next;
  }
  return out;
}

const PANEL_REMOVED_KINDS = ["usage", "linkedprs", "threads", "agents"];

function panelV3(byKey: Record<string, PanelEntry>): Record<string, PanelEntry> {
  return rewritePanelTabs(byKey, (t) => {
    if (PANEL_REMOVED_KINDS.includes(t.kind)) return null;
    if (t.kind !== "worktree") return t;
    const project = t.params.project ?? "";
    const path = t.params.path ?? "";
    if (!project || !path) return null;
    const params = { project, path };
    return { id: panelTabId("changes", params), kind: "changes", title: `Changes · ${t.title}`, params };
  });
}

function panelV4(byKey: Record<string, PanelEntry>): Record<string, PanelEntry> {
  return rewritePanelTabs(byKey, (t) => (t.kind === "pullrequest" ? { ...t, id: panelTabId("pullrequest", { number: t.params.number ?? "", slug: (t.params.slug ?? "").toLowerCase() }) } : t));
}

interface DiffV6 {
  own: boolean;
  title: string;
  from: PanelTab | null;
  active: boolean;
}

function checkoutOfV5(t: PanelTab): string {
  const p = t.params;
  if (t.kind === "changes" && p.project && p.path) return `${p.project}\x00${p.path}`;
  if (t.kind === "diff" && "scope" in p && p.project && p.worktree && p.path) return `${p.project}\x00${p.worktree}`;
  return "";
}

function panelV5(byKey: Record<string, PanelEntry>): Record<string, PanelEntry> {
  const out: Record<string, PanelEntry> = {};
  for (const [key, e] of Object.entries(byKey)) {
    const diffs = new Map<string, DiffV6>();
    for (const g of e.groups) {
      for (const t of g.tabs) {
        const k = checkoutOfV5(t);
        if (!k) continue;
        let d = diffs.get(k);
        if (!d) {
          d = { own: true, title: "Diff", from: null, active: false };
          diffs.set(k, d);
        }
        if (t.kind === "changes") {
          d.own = t.title === "Changes";
          d.title = t.title.startsWith("Changes") ? `Diff${t.title.slice("Changes".length)}` : t.title;
        } else if (!d.active) {
          d.from = t;
          d.active = g.active === t.id;
        }
      }
    }
    Object.assign(out, rewritePanelTabs({ [key]: e }, (t) => tabV6(t, diffs)));
  }
  return out;
}

function tabV6(t: PanelTab, diffs: Map<string, DiffV6>): PanelTab | null {
  const k = checkoutOfV5(t);
  if (!k) return t.kind !== "changes" && (t.kind !== "diff" || !("scope" in t.params)) ? t : null;
  const d = diffs.get(k);
  const project = t.params.project ?? "";
  const worktree = (t.kind === "changes" ? t.params.path : t.params.worktree) ?? "";
  const params: Record<string, string> = { project, worktree };
  let title = "Diff";
  if (d) {
    title = d.title;
    const f = d.from;
    if (f) {
      if (f.params.scope === "branch") params.head = "ref:HEAD";
      if (f.params.path) params.path = f.params.path;
      if (f.params.oldPath) params.oldPath = f.params.oldPath;
    }
    if (d.own) params.own = "1";
  }
  return { id: panelTabId("diff", { project, worktree }), kind: "diff", title, params };
}

// ---- legacy_window.go ----

/** TrackWindowTabs: the thread tabs a window opened before the import, after an op took prev to next. */
export function trackWindowTabs(marked: readonly string[], prev: State, next: State, resTab: string | undefined, window: boolean): string[] {
  const where = (st: State): Map<string, string> => {
    const out = new Map<string, string>();
    for (const sp of st.spaces) for (const p of panes(sp.root)) for (const tb of p.tabs ?? []) if (tb.kind === "thread") out.set(tb.id, `${sp.id}/${p.id}`);
    return out;
  };
  const before = where(prev);
  const after = where(next);
  const out = marked.filter((id) => {
    const at = after.get(id);
    if (at === undefined) return false;
    return !(!window && (resTab === id || before.get(id) !== at));
  });
  if (window) for (const id of after.keys()) if (!before.has(id) && !out.includes(id)) out.push(id);
  return out.sort(cmpStr);
}

