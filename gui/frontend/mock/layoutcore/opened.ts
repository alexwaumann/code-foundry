/**
 * opened.go: the tabs a thread opens while it is not on screen. They join its remembered set
 * with no place, are listed in ThreadState.opened, and are placed by the rules at the end of
 * the op that brings the thread on screen.
 */
import {
  activeTab,
  canTake,
  findPane,
  findTab,
  identify,
  isLinked,
  LayoutError,
  panes,
  prune,
  spaceOf,
  tabIndex,
  threadState,
  threadTabId,
  tryIdentify,
  viewport,
  type OpenedTab,
  type RememberedTab,
  type Result,
  type Space,
  type State,
  type Tab,
} from "./model";
import { carryOver, mergeTab, placeBy, takeRequest } from "./place";
import { owners } from "./thread";
import type { Tx } from "./tx";

const threadIds = (st: State): string[] => Object.keys(st.threads ?? {}).sort();

/** onScreen: the user sees thread, its tab in front in the current space or behind a linked tab it owns. */
function onScreen(t: Tx, thread: string): boolean {
  const at = findTab(t.st, threadTabId(t.st, thread));
  if (!at || at.sp.id !== t.st.current_space || at.pane.collapsed) return false;
  const act = activeTab(at.pane);
  return act === at.tab || (!!act && isLinked(act) && owners(t, act.thread ?? "").includes(thread));
}

/** ownerOnScreen: the nearest owner of thread's linked tabs that is on screen, or "". */
export function ownerOnScreen(t: Tx, thread: string): string {
  return owners(t, thread).find((o) => onScreen(t, o)) ?? "";
}

/** openLater: open_surface for a thread that is not on screen. */
export function openLater(t: Tx, sp: Space, tb: Tab, merge: boolean, pane: string, by: string): Result {
  const thread = tb.thread ?? "";
  const { kind, key } = identify(tb);
  const open = t.sameTab(sp, kind, key, "");
  const same = open ?? rememberedTab(t, thread, key);
  if (merge) mergeTab(same, tb);
  let res: Result;
  if (same) {
    carryOver(same, tb);
    takeRequest(same, tb);
    res = { space: sp.id, tab: same.id };
    const at = open && findTab(t.st, same.id);
    if (at) res = { space: at.sp.id, pane: at.pane.id, tab: same.id, rule: "1" };
    if (open || isOpened(t.st, same.id)) res.existing = true;
  } else {
    tb.key = key;
    delete tb.preview;
    if (!kind.renameable) delete tb.name;
    tb.id = t.newID("t-");
    remember(t, thread, tb);
    res = { space: sp.id, tab: tb.id };
  }
  const id = res.tab ?? "";
  forgetOpened(t.st, id);
  const askers = owners(t, thread).includes(by) ? [thread] : [thread, by];
  for (const th of askers) (threadState(t.st, th).opened ??= []).push({ tab: id, ...(pane ? { pane } : {}) });
  return res;
}

/** remember: thread's set takes tb with no place. */
function remember(t: Tx, thread: string, tb: Tab): void {
  (threadState(t.st, thread).remembered ??= { tabs: [] }).tabs.push({ tab: tb, pane: "", index: 0 });
}

/** showOpened: places every opened tab of a thread that is on screen, or whose lead is. */
export function showOpened(t: Tx, res: Result): void {
  if (!threadIds(t.st).some((id) => t.st.threads?.[id]?.opened)) return;
  dropGone(t.st);
  let placed = false;
  for (const id of threadIds(t.st)) {
    const ts = t.st.threads?.[id];
    if (!ts?.opened || ts.snoozed) continue;
    const lead = ownerOnScreen(t, id);
    const at = findTab(t.st, threadTabId(t.st, lead));
    if (!at) continue;
    const front = at.pane.active;
    for (const o of [...ts.opened]) {
      forgetOpened(t.st, o.tab);
      const open = findTab(t.st, o.tab);
      if (open) {
        t.show(open.sp, open.pane, o.tab, false);
        continue;
      }
      const r = placeOpened(t, at.sp, o, lead);
      if (r) res.placed = [...(res.placed ?? []), r.tab ?? ""];
    }
    // What landed in the thread's own pane waits behind it.
    const p = findPane(t.st, at.pane.id)?.pane;
    if (p && tabIndex(p, front) >= 0) p.active = front;
    placed = true;
  }
  if (placed) t.finish();
}

/** placeOpened: o's tab out of the remembered set it is in and into sp by the rules; null when it can't. */
function placeOpened(t: Tx, sp: Space, o: OpenedTab, lead: string): Result | null {
  const tb = takeRemembered(t.st, o.tab);
  if (!tb) return null;
  const [w, h] = viewport(t.opts.w ?? 0, t.opts.h ?? 0);
  const named = panes(sp.root).find((p) => p.id === o.pane);
  const chosen = named && canTake(sp, named, w, h, [tb]) ? named : null;
  let anchor = tb.thread ?? "";
  if (findTab(t.st, threadTabId(t.st, anchor))?.sp !== sp) anchor = lead;
  try {
    return placeBy(t, sp, chosen, tb, false, w, h, anchor, "", 0);
  } catch (err) {
    if (!(err instanceof LayoutError)) throw err;
    remember(t, tb.thread ?? "", tb);
    return null;
  }
}

/** bringOut: opens an opened tab now, for an op that says where it goes or gives it the focus. */
export function bringOut(t: Tx, id: string): void {
  const tb = openedTab(t.st, id);
  if (!tb) return;
  const sp = t.space(spaceOf(t.st, tb.thread));
  const actives = new Map(panes(sp.root).map((p) => [p.id, p.active]));
  forgetOpened(t.st, id);
  if (!placeOpened(t, sp, { tab: id }, tb.thread ?? "")) return;
  const p = findTab(t.st, id)?.pane;
  if (p && actives.get(p.id)) p.active = actives.get(p.id);
}

/** tabAnywhere: tab id, open or opened by a thread that is not on screen, with where it is. */
export function tabAnywhere(t: Tx, id: string): { res: Result; tab: Tab } {
  const held = openedTab(t.st, id);
  if (held) return { res: { space: spaceOf(t.st, held.thread), tab: id }, tab: held };
  const { sp, pane, tab } = t.tab(id);
  return { res: { space: sp.id, pane: pane.id, tab: tab.id }, tab };
}

/** State.OpenedTab: the tab a thread opened while it was not on screen that is in no pane yet. */
export function openedTab(st: State, id: string): Tab | null {
  if (!id || findTab(st, id) || !isOpened(st, id)) return null;
  for (const ts of Object.values(st.threads ?? {})) for (const rt of ts.remembered?.tabs ?? []) if (rt.tab.id === id) return rt.tab;
  return null;
}

export function isOpened(st: State, id: string): boolean {
  return Object.values(st.threads ?? {}).some((ts) => ts.opened?.some((o) => o.tab === id));
}

/** staysOpened: a remembered tab with no place to come back to, which restore leaves in its set. */
export function staysOpened(st: State, rt: RememberedTab): boolean {
  return !rt.pane && isOpened(st, rt.tab.id);
}

function forgetOpened(st: State, id: string): void {
  keepOpened(st, (tab) => tab !== id);
}

/** dropGone: takes off the tabs that are neither open nor remembered any more. */
function dropGone(st: State): void {
  const have = new Set<string>();
  for (const sp of st.spaces) for (const p of panes(sp.root)) for (const tb of p.tabs ?? []) have.add(tb.id);
  for (const ts of Object.values(st.threads ?? {})) for (const rt of ts.remembered?.tabs ?? []) have.add(rt.tab.id);
  keepOpened(st, (tab) => have.has(tab));
}

function keepOpened(st: State, keep: (tab: string) => boolean): void {
  for (const id of threadIds(st)) {
    const ts = st.threads?.[id];
    if (!ts?.opened) continue;
    ts.opened = ts.opened.filter((o) => keep(o.tab));
    if (ts.opened.length > 0) continue;
    delete ts.opened;
    prune(st, id);
  }
}

/** rememberedTab: thread's remembered tab with that key, in whichever set holds it. */
function rememberedTab(t: Tx, thread: string, key: string): Tab | null {
  for (const id of threadIds(t.st)) {
    for (const rt of t.st.threads?.[id]?.remembered?.tabs ?? []) if (rt.tab.thread === thread && tryIdentify(rt.tab)?.key === key) return rt.tab;
  }
  return null;
}

/** takeRemembered: takes the remembered tab with that id out of the set it is in. */
export function takeRemembered(st: State, id: string): Tab | null {
  for (const th of threadIds(st)) {
    const ts = st.threads?.[th];
    const i = ts?.remembered?.tabs.findIndex((rt) => rt.tab.id === id) ?? -1;
    if (!ts?.remembered || i < 0) continue;
    const [rt] = ts.remembered.tabs.splice(i, 1);
    if (ts.remembered.tabs.length === 0) {
      delete ts.remembered;
      prune(st, th);
    }
    return rt?.tab ?? null;
  }
  return null;
}
