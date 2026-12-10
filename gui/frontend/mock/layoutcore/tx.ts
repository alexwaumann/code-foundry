/**
 * op.go's tx: one op's working copy, with the lookups and the tab checks every op runs.
 */
import {
  checkDraftTab,
  fail,
  findPane,
  findTab,
  firstOpen,
  focusTab,
  followDrafts,
  identify,
  keepOneOpen,
  norm,
  panes,
  paneIds,
  q,
  spaceOf,
  type Kind,
  type Node,
  type Options,
  type Space,
  type State,
  type Tab,
  walk,
} from "./model";

/** Makes new ids: random for the mock daemon, sequential for the shared cases. */
export type IdSource = (prefix: string) => string;

const B32 = "abcdefghijklmnopqrstuvwxyz234567";

export const randomIds: IdSource = (prefix) => prefix + Array.from({ length: 8 }, () => B32[Math.floor(Math.random() * 32)]).join("");

/** "<prefix>n1", "<prefix>n2", ... per prefix: SeqIDs, which the cases expect. */
export function seqIds(): IdSource {
  const next = new Map<string, number>();
  return (prefix) => {
    const n = (next.get(prefix) ?? 0) + 1;
    next.set(prefix, n);
    return `${prefix}n${String(n)}`;
  };
}

/** usedIDs: every id of the state, a thread's remembered panes and a reopen history's ids included. */
export function usedIds(st: State): Set<string> {
  const used = new Set<string>();
  for (const sp of st.spaces) {
    used.add(sp.id);
    for (const d of sp.drafts ?? []) used.add(d.id);
    for (const e of sp.closed ?? []) {
      used.add(e.pane);
      for (const tb of e.tabs) used.add(tb.id);
    }
    walk(sp.root, (n) => {
      used.add(n.id);
      for (const t of n.tabs ?? []) used.add(t.id);
    });
  }
  for (const ts of Object.values(st.threads ?? {})) {
    if (ts.snoozed_tab) used.add(ts.snoozed_tab.pane);
    if (!ts.remembered) continue;
    used.add(ts.remembered.pane ?? "");
    for (const rt of ts.remembered.tabs) {
      used.add(rt.pane);
      used.add(rt.tab.id);
    }
  }
  return used;
}

export class Tx {
  private used: Set<string> | null = null;
  /** The collapsed panes the op opened because it focused one of their tabs (collapse.go). */
  revealed: string[] = [];
  constructor(
    public st: State,
    private readonly ids: IdSource,
    readonly opts: Options = {},
  ) {}

  /** Takes the ids in use now (Go sets tx.used before an import moves anything). */
  primeIds(): void {
    this.used ??= usedIds(this.st);
  }

  newID(prefix: string): string {
    this.used ??= usedIds(this.st);
    for (;;) {
      const id = this.ids(prefix);
      if (!this.used.has(id)) {
        this.used.add(id);
        return id;
      }
    }
  }

  /** The space with that id; "" is the current space. */
  space(id: string | undefined): Space {
    const want = id || this.st.current_space;
    return this.st.spaces.find((s) => s.id === want) ?? fail("not_found", `space ${q(want)}`);
  }

  spaceByID(id: string | undefined): Space {
    if (!id) fail("invalid_argument", "no space given");
    return this.space(id);
  }

  pane(id: string | undefined): { sp: Space; pane: Node } {
    if (!id) fail("invalid_argument", "no pane given");
    return findPane(this.st, id) ?? fail("not_found", `pane ${q(id)}`);
  }

  tab(id: string | undefined): { sp: Space; pane: Node; tab: Tab } {
    if (!id) fail("invalid_argument", "no tab given");
    return findTab(this.st, id) ?? fail("not_found", `tab ${q(id)}`);
  }

  spaceOf(thread: string | undefined): string {
    return spaceOf(this.st, thread);
  }

  /** prepare: checks a tab about to enter sp and fills its key and id; the open tab of the same identity, if any. */
  prepare(sp: Space, tb: Tab): Tab | null {
    const { kind, key } = identify(tb);
    tb.key = key;
    delete tb.preview;
    checkDraftTab(this.st, sp, tb);
    if (tb.kind === "thread" && this.spaceOf(tb.thread) !== sp.id) fail("failed_precondition", `thread ${tb.thread ?? ""} lives in space ${this.spaceOf(tb.thread)}, not ${sp.id}`);
    if (!kind.renameable) delete tb.name;
    const same = this.sameTab(sp, kind, key, "");
    if (same) return same;
    if (!tb.id) tb.id = this.newID("t-");
    else if (usedIds(this.st).has(tb.id)) fail("already_exists", `tab id ${q(tb.id)}`);
    return null;
  }

  sameTab(sp: Space, kind: Kind, key: string, skip: string): Tab | null {
    const spaces = kind.scope === "global" ? this.st.spaces : [sp];
    for (const s of spaces) for (const p of panes(s.root)) for (const t of p.tabs ?? []) if (t.key === key && t.id !== skip) return t;
    return null;
  }

  /** focusTab for an op that gives the tab the user's focus: a collapsed pane opens. */
  focusTab(sp: Space, pane: Node, id: string | undefined): void {
    if (pane.collapsed) {
      delete pane.collapsed;
      this.revealed.push(pane.id);
    }
    focusTab(sp, pane, id);
  }

  /** show: the focus rule for a tab just placed in pane. */
  show(sp: Space, pane: Node, id: string, focus: boolean | undefined): void {
    if (focus) {
      this.focusTab(sp, pane, id);
      this.st.current_space = sp.id;
    } else if (sp.focus !== pane.id) {
      pane.active = id;
    }
    if (!sp.focus) sp.focus = pane.id;
  }

  finish(): void {
    for (const sp of this.st.spaces) {
      sp.root = norm(sp.root);
      const ids = paneIds(sp.root);
      if (!ids.includes(sp.focus ?? "")) sp.focus = firstOpen(sp)?.id ?? ids[0] ?? "";
      if (!sp.focus) delete sp.focus;
      keepOneOpen(sp);
      const open = new Set(panes(sp.root).flatMap((p) => (p.tabs ?? []).map((t) => t.id)));
      const seen = new Set<string>();
      sp.mru = (sp.mru ?? []).filter((m) => {
        const keep = open.has(m) && !seen.has(m);
        seen.add(m);
        return keep;
      });
      if (sp.mru.length === 0) delete sp.mru;
      if (sp.closed?.length === 0) delete sp.closed;
      if (sp.drafts?.length === 0) delete sp.drafts;
    }
    followDrafts(this.st);
  }
}
