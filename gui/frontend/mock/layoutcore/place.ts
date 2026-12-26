/**
 * place.go: placement. A surface lands where it is open (rule 1), else by its kind (smart
 * placement), else beside its open thread by rules 2 to 6, else in the focused pane.
 */
import { GUTTER } from "../../src/shell/geometry/rects";
import {
  canTake,
  clampIndex,
  detach,
  fail,
  findTab,
  fitsBeside,
  focusedPane,
  holdsLinked,
  holdsThread,
  identify,
  insertBeside,
  isLinked,
  Layout,
  noRoom,
  paneById,
  panes,
  panesMode,
  q,
  sizeIn,
  tabIndex,
  threadTabId,
  viewport,
  type Edge,
  type Node,
  type Op,
  type Result,
  type Space,
  type Tab,
} from "./model";
import { admits, placeComposer, refold, surfacePane } from "./modes";
import { openLater, ownerOnScreen } from "./opened";
import { dropRemembered, keepThread, ownerOpen } from "./thread";
import type { Tx } from "./tx";
import { moveTab, num, str, tabArg } from "./ops";

/** OpenSurface: a surface other than a thread's own tab, by the placement rules. */
export function openSurface(t: Tx, o: Op): Result {
  if (!o.tab || typeof o.tab !== "object") fail("invalid_argument", "no tab given");
  const tb = tabArg(o);
  if (tb.kind === "thread") fail("invalid_argument", "a thread's own tab opens with open_thread");
  let sp: Space;
  let pane: Node | null = null;
  if (str(o, "pane")) {
    const p = t.pane(str(o, "pane"));
    sp = p.sp;
    pane = p.pane;
    if (str(o, "space") && sp.id !== str(o, "space")) fail("invalid_argument", `pane ${str(o, "pane")} is not in space ${str(o, "space")}`);
  } else if (str(o, "space")) sp = t.space(str(o, "space"));
  else if (ownHas(t, str(o, "own"), tb)) sp = findTab(t.st, str(o, "own"))?.sp ?? t.space("");
  else if (isLinked(tb)) sp = t.space(t.spaceOf(tb.thread));
  else sp = t.space("");
  const index = typeof o.index === "number" ? o.index : undefined;
  const placed = index !== undefined || str(o, "edge") !== "";
  if (placed && index !== undefined && (!str(o, "pane") || str(o, "edge"))) fail("invalid_argument", "index goes with a pane and no edge");
  const by = str(o, "by");
  if (!placed && by && o.focus !== true && isLinked(tb) && tb.kind !== "compose" && !ownerOnScreen(t, tb.thread ?? "") && !ownerOnScreen(t, by)) {
    return openLater(t, sp, tb, o.merge === true, str(o, "pane"), by);
  }
  if (o.merge === true) {
    const { kind, key } = identify(tb);
    mergeTab(t.sameTab(sp, kind, key, ""), tb);
  }
  const [w, h] = viewport(num(o, "w"), num(o, "h"));
  const behind = str(o, "behind");
  const focus = o.focus === true;
  let keep: Node | null = null;
  const bp = findTab(t.st, behind)?.pane;
  if (behind && !focus && bp && bp.active === behind) keep = bp;
  delete tb.stays;
  if (o.user === true && isLinked(tb) && !ownerOpen(t, sp, tb.thread ?? "")) tb.stays = true;
  let res = placeBy(t, sp, pane, tb, focus, w, h, tb.thread ?? "", str(o, "edge") as Edge | "", num(o, "frac"));
  // Under Panes and Single a new composer was seated where its place says (placeComposer).
  const seated = panesMode(t.opts.mode) && tb.kind === "compose" && res.existing !== true;
  if (placed && !seated) res = moveOpened(t, res, o);
  if (keep && res.pane === keep.id && tabIndex(keep, behind) >= 0) keep.active = behind;
  return res;
}

/** ownHas: the open tab own (the tab of the page that asks, OpenSurface.Own) has tb's identity. */
function ownHas(t: Tx, own: string, tb: Tab): boolean {
  const open = own ? findTab(t.st, own)?.tab : undefined;
  return !!open && open.kind === tb.kind && open.key === identify(tb).key;
}

/** moveOpened: the tab just placed (res) moved where o's index and edge say, as move_tab does, the user's focus left where it was unless o takes it. */
function moveOpened(t: Tx, res: Result, o: Op): Result {
  const sp = t.space(res.space);
  const focused = sp.focus ?? "", mru = sp.mru ? [...sp.mru] : undefined;
  const active = paneById(sp, focused)?.active;
  const mv: Op = { op: "move_tab", tab: res.tab ?? "", w: num(o, "w"), h: num(o, "h") };
  for (const k of ["pane", "edge"]) if (str(o, k)) mv[k] = str(o, k);
  if (typeof o.index === "number") mv.index = o.index;
  if (num(o, "frac")) mv.frac = num(o, "frac");
  const moved = moveTab(t, mv);
  const out: Result = { ...res, space: moved.space, pane: moved.pane, rule: "pane" };
  const to = t.space(moved.space);
  const pane = paneById(to, moved.pane);
  if (o.focus === true || !pane) return out;
  // move_tab focuses what it moves: give the focus back, and show the tab as a placed one.
  const fp = paneById(sp, focused);
  if (fp) {
    sp.focus = focused;
    if (mru) sp.mru = mru;
    else delete sp.mru;
    if (tabIndex(fp, active) >= 0) fp.active = active;
  }
  t.show(to, pane, out.tab ?? "", false);
  return out;
}

export function place(t: Tx, sp: Space, chosen: Node | null, tb: Tab, focus: boolean, w: number, h: number): Result {
  return placeBy(t, sp, chosen, tb, focus, w, h, tb.thread ?? "", "", 0);
}

/** placeBy: place, the rules measured from the pane of thread anchor's tab. */
export function placeBy(t: Tx, sp: Space, chosenIn: Node | null, tb: Tab, focus: boolean, w: number, h: number, anchor: string, edge: Edge | "", share: number): Result {
  const inPanes = panesMode(t.opts.mode);
  let chosen = chosenIn;
  if (inPanes && chosen && tb.kind !== "compose" && holdsThread(chosen)) chosen = null;
  const same = t.prepare(sp, tb);
  if (isLinked(tb)) {
    dropRemembered(t, tb.thread ?? "", tb.key ?? "");
    keepThread(t, tb.thread ?? "");
  }
  if (same) {
    if (inPanes && same.kind === "compose") chosen = null;
    carryOver(same, tb);
    return placeExisting(t, sp, chosen, same, tb, focus);
  }
  if (inPanes && tb.kind === "compose") return placeComposer(t, sp, chosen, tb, focus, edge, share, w, h);
  const put = (p: Node, at: number, rule: string): Result => {
    if (inPanes && holdsThread(p)) {
      const { pane: np, fold } = surfacePane(t, sp, p, tb, w, h);
      t.show(sp, np, tb.id, focus);
      if (fold) refold(t, np.id);
      return { space: sp.id, pane: np.id, tab: tb.id, rule, ...(fold ? { collapsed: true } : {}) };
    }
    const tabs = (p.tabs ??= []);
    tabs.splice(clampIndex(at, tabs.length), 0, tb);
    t.show(sp, p, tb.id, focus);
    return { space: sp.id, pane: p.id, tab: tb.id, rule };
  };
  if (chosen) {
    if (!canTake(sp, chosen, w, h, [tb])) noRoom();
    return put(chosen, tabIndex(chosen, chosen.active) + 1, "pane");
  }
  const at = findTab(t.st, threadTabId(t.st, anchor));
  let tp: Node | null = at?.pane ?? null;
  if (!isLinked(tb) || !tp || at?.sp !== sp) tp = null;
  const byKind = kindHost(t, sp, tp, tb, w, h);
  if (byKind) return put(byKind.pane, byKind.at, byKind.rule);
  if (!tp) {
    let fp = hostPane(sp, w, h, tb);
    let rule = "focused";
    if (tb.kind === "compose") {
      const host = threadHost(t, sp, w, h, tb);
      fp = host.pane;
      if (host.near) rule = "near";
    }
    if (!fp) {
      const np: Node = { t: "pane", id: t.newID("p-"), tabs: [tb], active: tb.id };
      sp.root = np;
      t.show(sp, np, tb.id, focus);
      return { space: sp.id, pane: np.id, tab: tb.id, rule: "focused" };
    }
    return put(fp, tabIndex(fp, fp.active) + 1, rule);
  }
  const L = new Layout(sp.root, w, h);
  const thread = tb.thread ?? "";

  // Rule 2: a pane holding this thread's linked tabs, after the last of them.
  const mine = panes(sp.root).filter((p) => lastLinkedOf(p, thread) >= 0 && canTake(sp, p, w, h, [tb]) && admits(t, p, tb));
  if (mine.length > 0) {
    const p = rank(L, tp, thread, mine, false)[0] as Node;
    return put(p, lastLinkedOf(p, thread) + 1, "2");
  }

  // Rule 3: a pane next to the thread's pane holding linked surfaces.
  const next: Node[] = [];
  for (const side of SIDE_ORDER) {
    for (const id of L.sideNeighbours(tp.id, side)) {
      const p = panes(sp.root).find((x) => x.id === id);
      if (p && holdsLinked(p) && !next.includes(p) && canTake(sp, p, w, h, [tb]) && admits(t, p, tb)) next.push(p);
    }
  }
  if (next.length > 0) {
    const p = rank(L, tp, thread, next, true)[0] as Node;
    return put(p, (p.tabs ?? []).length, "3");
  }

  // Rule 4: any pane of the space holding linked surfaces.
  const holding = panes(sp.root).filter((p) => holdsLinked(p) && canTake(sp, p, w, h, [tb]) && admits(t, p, tb));
  if (holding.length > 0) {
    const p = rank(L, tp, thread, holding, false)[0] as Node;
    return put(p, (p.tabs ?? []).length, "4");
  }

  // Rule 5: room for a new pane to the right of the thread's pane.
  const frac = roomBeside(L.rect(tp.id).w, tb.kind);
  if (frac !== undefined && fitsBeside(sp, tp.id, "right", w, h, [tb])) {
    const np: Node = { t: "pane", id: t.newID("p-"), tabs: [tb], active: tb.id };
    insertBeside(sp, tp.id, "right", np, frac, t.newID("s-"));
    t.show(sp, np, tb.id, focus);
    return { space: sp.id, pane: np.id, tab: tb.id, rule: "5" };
  }

  // Rule 6: the thread's own pane, right after the thread's tab.
  return put(tp, tabIndex(tp, threadTabId(t.st, anchor)) + 1, "6");
}

// diffBack (merge.go): a Diff tab's params while it shows one commit, and those they put back.
const DIFF_BACK = { commit: "", backBase: "base", backHead: "head", backPath: "path", backOldPath: "oldPath" };

/** mergeTab: what an op with merge does not name is the open tab's, and "" takes a param away. */
export function mergeTab(same: Tab | null, req: Tab): void {
  const params = new Map(Object.entries(same?.params ?? {}));
  if (same) req.title = same.title;
  const asked = req.params ?? {};
  if (same?.kind === "diff" && params.get("commit") && ["base", "head", "path"].some((name) => name in asked)) {
    for (const [from, to] of Object.entries(DIFF_BACK)) {
      if (to) params.set(to, params.get(from) ?? "");
      params.delete(from);
    }
  }
  for (const [name, v] of Object.entries(asked)) params.set(name, v);
  req.params = Object.fromEntries([...params].filter(([, v]) => v));
}

// fileKept (file.go): what a File tab is in the middle of, each after the param it belongs to.
const FILE_KEPT = [["asker", "askId", "note", "askSaved", "edit"], ["page", "title"], ["heldFor"]];

// fileAt (file.go): the place in the file that a File tab goes to.
const FILE_AT = ["line", "endLine", "seq"];

/** reopenFile: an open File tab keeps what it is in the middle of; a request with a look changes that alone, and the line it names. */
function reopenFile(same: Tab, req: Tab): void {
  const { params } = req;
  const was = same.params;
  if (same.kind !== "file" || !params) return;
  const look = params.look;
  if (look) {
    // A line asked for takes the place of the tab's whole place in the file.
    const next: Record<string, string> = Object.fromEntries(Object.entries(was ?? {}).filter(([name]) => !params.line || !FILE_AT.includes(name)));
    if (params.line) {
      for (const name of FILE_AT) {
        const v = params[name];
        if (v) next[name] = v;
      }
    }
    next.look = look;
    // withLook: Rendered ends the tab's being open to edit, but not a thread's request to edit it.
    if (look === "rendered" && !next.askId) delete next.edit;
    req.params = next;
    req.title = same.title;
    return;
  }
  if (!was) return;
  if (was.page && !params.page) req.title = same.title;
  for (const kept of FILE_KEPT) {
    const first = kept[0] ?? "";
    if (was[first] && !params[first]) for (const name of kept) if (was[name]) params[name] = was[name];
  }
}

/** carryOver: gives req what the open tab of its identity is in the middle of and req does not name. */
export function carryOver(same: Tab, req: Tab): void {
  // A pull request's diff opened without a file goes on at the one it shows.
  if (req.kind === "prdiff" && req.params && !req.params.path && same.params?.path) req.params.path = same.params.path;
  // keepSeq (merge.go): the number of a diff's last opening never goes back.
  if ((same.kind === "diff" || same.kind === "prdiff") && req.params && !req.params.seq && same.params?.seq) req.params.seq = same.params.seq;
  reopenFile(same, req);
  // keepGalleryOpen (gallery.go): the image a plugin's page has open stays across a re-open.
  if (same.kind === "gallery" && req.params && !req.params.open && same.params?.open) req.params.open = same.params.open;
}

/** takeRequest: the open tab takes the params and the title of a request to open it again. */
export function takeRequest(same: Tab, req: Tab): void {
  if (req.params !== undefined) same.params = req.params;
  if (req.title) same.title = req.title;
}

/** placeExisting: rule 1. */
export function placeExisting(t: Tx, sp: Space, chosen: Node | null, same: Tab, req: Tab, focus: boolean): Result {
  takeRequest(same, req);
  const at = findTab(t.st, same.id);
  if (!at) fail("broken", `tab ${q(same.id)} went missing`);
  let pane = at.pane;
  if (chosen && !isLinked(same) && at.sp === sp && pane !== chosen) {
    detach(sp, pane, same.id);
    (chosen.tabs ??= []).splice(tabIndex(chosen, chosen.active) + 1, 0, same);
    pane = chosen;
  }
  t.show(at.sp, pane, same.id, focus);
  return { space: at.sp.id, pane: pane.id, tab: same.id, existing: true, rule: "1" };
}

/** kindHost: where smart placement puts tb by its kind, or null. */
export function kindHost(t: Tx, sp: Space, tp: Node | null, tb: Tab, w: number, h: number): { pane: Node; at: number; rule: string } | null {
  if (t.opts.no_smart_placement || tb.kind === "compose") return null;
  const from = tp ?? focusedPane(sp);
  if (!from) return null;
  const holding = (match: (x: Tab) => boolean): Node[] => panes(sp.root).filter((p) => !p.collapsed && (p.tabs ?? []).some(match) && canTake(sp, p, w, h, [tb]) && admits(t, p, tb));
  const L = new Layout(sp.root, w, h);
  const thread = tb.thread ?? "";
  if (isLinked(tb)) {
    const mine = (x: Tab): boolean => x.kind === tb.kind && isLinked(x) && x.thread === thread;
    const c = holding(mine);
    if (c.length > 0) {
      const p = rank(L, from, thread, c, false)[0] as Node;
      return { pane: p, at: lastIndex(p.tabs ?? [], mine) + 1, rule: "kind" };
    }
  }
  if (tb.kind === "terminal") return null;
  const c = holding((x) => x.kind === tb.kind);
  if (c.length > 0) {
    const p = rank(L, from, thread, c, false)[0] as Node;
    return { pane: p, at: (p.tabs ?? []).length, rule: "kind-any" };
  }
  return null;
}

function lastIndex(tabs: Tab[], match: (x: Tab) => boolean): number {
  for (let i = tabs.length - 1; i >= 0; i--) if (match(tabs[i] as Tab)) return i;
  return -1;
}

const SIDE_ORDER: Edge[] = ["right", "left", "bottom", "top"];

/** rank: candidate panes for rules 2 to 4 and the kind rules, best first. */
export function rank(L: Layout, tp: Node, thread: string, cands: readonly Node[], bySide: boolean): Node[] {
  const r = L.rect(tp.id);
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const side = (p: Node): number => {
    if (!bySide) return 0;
    const i = SIDE_ORDER.findIndex((s) => L.sideNeighbours(tp.id, s).includes(p.id));
    return i < 0 ? SIDE_ORDER.length : i;
  };
  const dist = (p: Node): number => {
    const o = L.rect(p.id);
    return Math.abs(o.x + o.w / 2 - cx) + Math.abs(o.y + o.h / 2 - cy);
  };
  const mineFirst = (p: Node): number => (lastLinkedOf(p, thread) >= 0 ? 0 : 1);
  return [...cands].sort((a, b) => mineFirst(a) - mineFirst(b) || side(a) - side(b) || dist(a) - dist(b));
}

/** roomBeside: the share a new pane of kind takes to the right of a pane width wide (rule 5). */
function roomBeside(width: number, kind: string): number | undefined {
  const room = width - GUTTER;
  if (room <= 0) return undefined;
  const px = sizeIn(kind, room);
  return px === undefined ? undefined : px / room;
}

export function lastLinkedOf(p: Node, thread: string): number {
  const tabs = p.tabs ?? [];
  for (let i = tabs.length - 1; i >= 0; i--) {
    const tb = tabs[i] as Tab;
    if (isLinked(tb) && tb.thread === thread) return i;
  }
  return -1;
}

/** hostPane: the focused pane when it can take tb, else the most recently focused that can, else the focused one. */
export function hostPane(sp: Space, w: number, h: number, tb: Tab): Node | undefined {
  const fp = focusedPane(sp);
  if (!fp || canTake(sp, fp, w, h, [tb])) return fp;
  return recentTaker(sp, w, h, tb) ?? fp;
}

/** threadHost: where a thread's own tab, or a composer, opens when nothing chose a pane. */
export function threadHost(t: Tx, sp: Space, w: number, h: number, tb: Tab): { pane: Node | undefined; near: boolean } {
  const fp = focusedPane(sp);
  if (t.opts.no_smart_placement || !fp) return { pane: hostPane(sp, w, h, tb), near: false };
  if (holdsThread(fp) && canTake(sp, fp, w, h, [tb])) return { pane: fp, near: false };
  const cands = panes(sp.root).filter((p) => p !== fp && !p.collapsed && holdsThread(p) && canTake(sp, p, w, h, [tb]));
  if (cands.length === 0) return { pane: hostPane(sp, w, h, tb), near: false };
  return { pane: rank(new Layout(sp.root, w, h), fp, "", cands, false)[0], near: true };
}

function recentTaker(sp: Space, w: number, h: number, tb: Tab): Node | undefined {
  const all = panes(sp.root);
  const order: Node[] = [];
  for (const id of sp.mru ?? []) for (const p of all) if (tabIndex(p, id) >= 0 && !order.includes(p)) order.push(p);
  for (const p of all) if (!order.includes(p)) order.push(p);
  return order.find((p) => !p.collapsed && canTake(sp, p, w, h, [tb]));
}

