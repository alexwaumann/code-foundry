/**
 * The hello example's demo surface in the mock daemon (docs/notes/plugins-5-gui.md),
 * driven from the captured views of the real one
 * (internal/store/plugin/testdata/hello-demo). The plugins themselves, their surfaces'
 * instances and PluginService's store are mock/pluginStore.ts.
 *
 * The demo acts like the real plugin (plugins/examples/hello/surface.go): tabs, a click
 * counter in the header, Pin, a form whose save needs a name (else the plugin refuses)
 * and toasts "Saved", a build that appends six log lines 300 ms apart.
 *
 * Controls (mock/server.ts): POST /__mock/plugin/demotab?tab=…
 * (the demo shows a tab, "stress" included: two threads and a terminal), POST
 * /__mock/plugin/terminals?count=N (the plugin owns terminals t-wall-0..), GET /__mock/plugin/acts.
 */
import { readFileSync } from "node:fs";
import { branchField, reviewersField, stringsOf } from "./pluginPickers";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { PluginState, SurfacePhase, type SurfaceUpdateSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import { Hub } from "./hub";
import type { PageView } from "./pluginPages";
import { applyToCustom, TodoState, type RowOp } from "./pluginRows";
import { buildIndex, type ActionIndex } from "./pluginSurface";
import { sortTable } from "./pluginTable";

export type SurfaceUpdateInit = MessageInitShape<typeof SurfaceUpdateSchema>;

/**
 * An act as the demo gets it (the plugin's surface/act): the element's key and kind, its
 * event and data, the node it belongs to, a row act's op. The value is a tab's or a
 * select's key, a sort's direction, a search's query or a change's value.
 */
export interface DemoAct {
  key: string;
  kind: string;
  event: string;
  data?: string;
  node?: string;
  op?: RowOp;
}

/** How long a replaced view version still takes acts (surface.go versionGrace), and how many are kept. */
const VERSION_GRACE_MS = 3000;
const MAX_VERSIONS = 64;

/** The hello plugin's own thread and terminal in the default world (mock/world.ts seeds them; the demo's Assistant and Shell tabs show them). */
export const HELLO_THREAD = "s-hello-assistant";
export const HELLO_TERMINAL = "t-hello-clock";

/** The views were captured at this moment; their times shift by (now - this). */
const CAPTURED_AT = Date.parse("2026-10-18T09:02:16.311-05:00");

function fixture(name: string): Record<string, unknown> {
  const url = new URL(`../../../internal/store/plugin/testdata/hello-demo/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as Record<string, unknown>;
}

/** Every `"at": "<RFC 3339>"` in a JSON value moved by `shiftMs`. */
function shiftTimes(v: unknown, shiftMs: number): unknown {
  if (Array.isArray(v)) return v.map((x) => shiftTimes(x, shiftMs));
  if (v === null || typeof v !== "object") return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    out[k] = k === "at" && typeof x === "string" ? new Date(Date.parse(x) + shiftMs).toISOString() : shiftTimes(x, shiftMs);
  }
  return out;
}

type Node = Record<string, unknown> & { key: string };

/** The node lists a node holds: a section's children, each column's, a pane's, each grid item's, a group's items, a container's, a master-detail's detail, a tabs node's children (api/plugin.ts childLists). */
function childListsOf(n: Node): Node[][] {
  const sec = n.section as { children?: Node[] } | undefined;
  const cols = n.columns as { items?: { children?: Node[] }[] } | undefined;
  const pane = n.pane as { children?: Node[] } | undefined;
  const grid = n.grid as { items?: { children?: Node[] }[] } | undefined;
  const group = n.group as { items?: Node[] } | undefined;
  const box = n.container as { children?: Node[] } | undefined;
  const md = n.masterDetail as { detail?: Node[] } | undefined;
  const tabs = n.tabs as { children?: Node[] } | undefined;
  return [sec?.children, ...(cols?.items ?? []).map((c) => c.children), pane?.children, ...(grid?.items ?? []).map((it) => it.children), group?.items, box?.children, md?.detail, tabs?.children].filter(
    (l): l is Node[] => Array.isArray(l),
  );
}

/** A view's node lists: the toolbar, the body and the footer (api/plugin.ts VIEW_LISTS). */
function viewListsOf(view: Record<string, unknown>): Node[][] {
  return [view.toolbar, view.nodes, view.footer].filter((l): l is Node[] => Array.isArray(l));
}

/** Applies f to the node with `key` (at any depth); returns whether it found it. */
function patchNode(nodes: Node[], key: string, f: (n: Node) => void): boolean {
  for (const n of nodes) {
    if (n.key === key) {
      f(n);
      return true;
    }
    for (const children of childListsOf(n)) if (patchNode(children, key, f)) return true;
  }
  return false;
}


/** The node with `key` (at any depth), or undefined. */
function findNode(nodes: Node[], key: string): Node | undefined {
  let out: Node | undefined;
  patchNode(nodes, key, (n) => {
    out = n;
  });
  return out;
}

/**
 * The Overview with its Failing card pressed, as the real plugin renders it
 * (plugins/examples/hello/charts.go): the card pressed, the chart only the failed builds
 * with their first and last labels. The captured view is unfiltered.
 */
function patchFailedOnly(nodes: Node[]): void {
  patchNode(nodes, "build-stats", (n) => {
    const card = (n.stats as { cards: { key: string; pressed?: boolean }[] }).cards.find((c) => c.key === "stat-failing");
    if (card) card.pressed = true;
  });
  patchNode(nodes, "build-times", (n) => {
    const chart = n.bars as { subtitle?: unknown; startLabel?: string; endLabel?: string; bars: { key: string; status?: string }[] };
    chart.bars = chart.bars.filter((b) => b.status === "failed");
    chart.subtitle = "failed builds";
    const label = (b: { key: string } | undefined) => (b ? `#${b.key.replace("build-", "")}` : "");
    chart.startLabel = label(chart.bars[0]);
    chart.endLabel = label(chart.bars[chart.bars.length - 1]);
  });
}

/** The Runs tab's runs (the real plugin's layoutRuns) and how long each took (runs.go runTook). */
const RUNS = [
  { n: 6, status: "running", branch: "main" },
  { n: 5, status: "failed", branch: "cf/fix" },
  { n: 4, status: "ok", branch: "main" },
  { n: 3, status: "failed", branch: "cf/retry" },
  { n: 2, status: "ok", branch: "cf/fix" },
  { n: 1, status: "ok", branch: "main" },
] as const;

function runKey(n: number): string {
  return `runs-run-${String(n)}`;
}

/** A run's log lines (runs.go runLog): a failed run's last step is an error, the running one stops at step 9. */
function runLog(r: (typeof RUNS)[number]): { text: string; tone?: string }[] {
  const lines: { text: string; tone?: string }[] = Array.from({ length: 12 }, (_, i) => ({ text: `build ${String(r.n)}  step ${String(i + 1).padStart(2, "0")}  ok` }));
  if (r.status === "failed") lines[11] = { text: `build ${String(r.n)}  step 12  FAIL: 1 test failed`, tone: "error" };
  if (r.status === "running") return [...lines.slice(0, 8), { text: `build ${String(r.n)}  step 09  running…`, tone: "muted" }];
  return lines;
}

/**
 * The Runs tab as the real plugin renders it (plugins/examples/hello/runs.go): the chosen
 * row and its detail (facts, then the detail's own tabs: Overview with the note form, Log
 * with a pane of the run's log). The captured view has nothing chosen.
 */
function patchRuns(nodes: Node[], st: { selected: string; tab: string; notes: Record<string, string> }): void {
  patchNode(nodes, "runs-md", (n) => {
    const md = n.masterDetail as Record<string, unknown>;
    const r = RUNS.find((x) => runKey(x.n) === st.selected);
    if (!r) return;
    md.selected = st.selected;
    const pill = r.status === "running" ? { label: "running" } : r.status === "failed" ? { label: "failed", tone: "error" } : { label: "passed", tone: "ok" };
    const took = { spans: [{ duration: { ms: (60 + 37 * r.n) * 1000 } }] };
    const tab = st.tab === "runs-tab-log" ? "runs-tab-log" : "runs-tab-overview";
    const log = runLog(r);
    const note = st.notes[st.selected];
    const children =
      tab === "runs-tab-log"
        ? [{ key: "runs-log-pane", pane: { height: 240, children: [{ key: "runs-log", log: { title: `build ${String(r.n)}`, lines: log } }] } }]
        : [
            { key: "runs-summary", markdown: { source: `**Build #${String(r.n)}** on \`${r.branch}\`: ${String(log.length)} steps. A **tabs** node gives the detail its own tabs; the note below keeps its draft per run and per tab.` } },
            {
              key: "runs-note-form",
              form: {
                fields: [{ key: "runs-note", name: "note", label: "Note", input: { placeholder: "Add a note to this run", ...(note ? { value: note } : {}) } }],
                submit: { key: "runs-note-save", label: "Save note", action: { event: "runs-note" } },
              },
            },
          ];
    md.detail = [
      {
        key: "runs-facts",
        pairs: {
          items: [
            { key: "runs-f-branch", label: "Branch", value: { spans: [{ text: r.branch, mono: true }] } },
            { key: "runs-f-status", label: "Status", pill },
            { key: "runs-f-took", label: "Took", value: took },
          ],
        },
      },
      {
        key: "runs-tabs",
        tabs: {
          items: [{ key: "runs-tab-overview", label: "Overview" }, { key: "runs-tab-log", label: "Log", ...(r.status === "failed" ? { badge: { label: "1 error", tone: "error" } } : {}) }],
          active: tab,
          children,
        },
      },
    ];
  });
}


/**
 * Layout fuzzing controls (e2e/plugins-layout-fuzz.spec.ts; POST /__mock/plugin/demotab with
 * a `__` tab): `__viewdelay:<ms>` publishes each new view that long after the act returns
 * (the daemon coalesces views, DefaultCoalesce 100 ms, so its act answers first);
 * `__actdelay:<ms>` makes every act take that long; `__failnext:<key>` refuses the next act
 * on that key; `view:<json>` shows a custom view ({view, details?, tabChildren?}): a
 * master-detail's select sets its selected row and detail (details[node][row], else a
 * text), a node tab its active tab and children (tabChildren[node][tab], else a text), a
 * view tab its active tab; other acts re-render. Reset with the mock.
 */
export const fuzzControl = { viewDelayMs: 0, actDelayMs: 0, failNext: new Set<string>() };

interface CustomSpec {
  view: Record<string, unknown>;
  details?: Record<string, Record<string, Node[]>>;
  tabChildren?: Record<string, Record<string, Node[]>>;
  selected: Record<string, string>;
  active: Record<string, string>;
  viewTab?: string;
}

/** The custom view with the user's choices applied (selected rows, node tabs, the view tab). */
function customView(spec: CustomSpec): Record<string, unknown> {
  const v = JSON.parse(JSON.stringify(spec.view)) as Record<string, unknown>;
  if (spec.viewTab !== undefined && v.tabs) (v.tabs as { active: string }).active = spec.viewTab;
  const walk = (nodes: Node[]) => {
    for (const n of nodes) {
      const md = n.masterDetail as { selected?: string; detail: Node[] } | undefined;
      if (md && n.key in spec.selected) {
        const sel = spec.selected[n.key] ?? "";
        if (sel !== (md.selected ?? "")) md.detail = spec.details?.[n.key]?.[sel] ?? [{ key: `${n.key}-d-${sel}`, text: { content: `Detail of ${sel}` } }];
        md.selected = sel;
      }
      const tabs = n.tabs as { active: string; children: Node[] } | undefined;
      if (tabs && n.key in spec.active) {
        const act = spec.active[n.key] ?? "";
        if (act !== tabs.active) tabs.children = spec.tabChildren?.[n.key]?.[act] ?? [{ key: `${n.key}-c-${act}`, text: { content: `Tab ${act}` } }];
        tabs.active = act;
      }
      for (const children of childListsOf(n)) walk(children);
    }
  };
  for (const l of viewListsOf(v)) walk(l);
  return v;
}

/** One open demo instance: the real plugin's state, the view it renders, its watchers. */
export class DemoInstance {
  tab = "overview";
  clicks = 0;
  pinned = false;
  saved: Record<string, unknown> | null = null;
  tokenStored = false;
  resetToken = 0;
  build = 0;
  running = false;
  /** Build #2's priority on the Overview tab, picked in its row's menu (the real plugin's demo.priority). */
  priority = "normal";
  /** The Layout tab's toolbar filter (the real plugin's layoutFilter). */
  layoutFilter = { status: "", query: "", resets: 0, branches: [] as string[], branchQuery: "" };
  /** The Form tab's reviewers picker's last search (the real plugin's peopleQuery). */
  peopleQuery = "";
  /** The Overview's Failing card narrows its chart to the failed builds (charts.go). */
  failedOnly = false;
  /** The Runs tab's Builds table order (the real plugin's buildsState; mock/pluginTable.ts). */
  buildsSort: { column: string; dir: "asc" | "desc" } = { column: "b-num", dir: "desc" };
  /** The Todo tab's tasks (the real plugin's todoState; mock/pluginRows.ts). */
  readonly todo = new TodoState();
  /** The Runs tab's state (the real plugin's runsState): the chosen run, the detail's tab, notes by run. */
  runs: { selected: string; tab: string; notes: Record<string, string> } = { selected: "", tab: "", notes: {} };
  buildLog = "";
  /** A custom view (fuzzControl's `view:<json>`), shown while tab is "custom". */
  custom: CustomSpec | null = null;
  version = 0;
  view: Record<string, unknown> | null = null;
  /** A page plugin's document beside the view (mock/pluginPages.ts). */
  page: PageView | null = null;
  /** The acting elements of the versions acts may still name (the daemon's index by version). */
  readonly indexes = new Map<number, ActionIndex>();
  phase = SurfacePhase.OPENING;
  message = "";
  /** What the page on screen did not catch (PluginService.ReportPageErrors). */
  pageErrors: { message: string; failed: boolean; count: number }[] = [];
  readonly openedAt = Date.now();
  /** The minimal example's counter (its status surface). */
  count = 0;
  readonly hub = new Hub<SurfaceUpdateInit>();
  private timers: ReturnType<typeof setTimeout>[] = [];

  constructor(
    readonly key: string,
    readonly threadId: string,
    private readonly onPin: (threadId: string, pinned: boolean) => void,
    private readonly send: (threadId: string, text: string) => void = () => undefined,
  ) {}

  state(pluginState: PluginState): SurfaceUpdateInit {
    return { update: { case: "state", value: { instance: this.key, phase: this.phase, message: this.message, pluginState, pageErrors: this.pageErrors } } };
  }

  viewUpdate(): SurfaceUpdateInit | null {
    if (!this.view) return null;
    const value = { instance: this.key, version: BigInt(this.version), viewJson: JSON.stringify(this.view), ...this.page };
    if (this.key.startsWith("minimal/status/")) {
      const files: Record<string, { mime: string; data: Uint8Array }> = {};
      for (const [file, mime] of [["index.html", "text/html"], ["app.js", "text/javascript"], ["style.css", "text/css"]] as const) {
        files["ui/" + file] = { mime, data: readFileSync(new URL("../../../plugins/examples/minimal/ui/" + file, import.meta.url)) };
      }
      return { update: { case: "view", value: { ...value, pageAssets: { entry: "ui/index.html", files } } } };
    }
    return { update: { case: "view", value } };
  }

  render(): void {
    if (this.tab === "custom" && this.custom) {
      this.show(customView(this.custom));
      return;
    }
    const shift = this.openedAt - CAPTURED_AT;
    // "stress" (POST /__mock/plugin/demotab?tab=stress; not in the captured views): two
    // thread nodes and a terminal in one view.
    const v = shiftTimes(fixture(this.tab === "stress" ? "assistant" : this.tab), shift) as Record<string, unknown>;
    if (this.tab === "stress") {
      (v.tabs as { items: { key: string; label: string }[] }).items.push({ key: "stress", label: "Stress" });
      v.nodes = [
        { key: "stress-a", thread: { threadId: HELLO_THREAD, height: 200 } },
        { key: "stress-b", thread: { threadId: "s-1", readOnly: true, height: 200 } },
        { key: "stress-t", terminal: { terminalId: HELLO_TERMINAL, title: "Clock", rows: 6 } },
        { key: "stress-bar", actions: { buttons: [{ key: "click", label: "Click", action: { event: "click" } }] } },
      ];
    }
    const header = v.header as Record<string, unknown>;
    header.trailing = { spans: [{ text: `${String(this.clicks)} ${this.clicks === 1 ? "click" : "clicks"}`, tone: "muted" }] };
    const subline = header.subline as { spans: { text?: string; mono?: boolean }[] };
    const idSpan = subline.spans.find((s) => s.mono);
    if (idSpan) idSpan.text = this.threadId;
    (v.tabs as { active: string }).active = this.tab;
    const nodes = v.nodes as Node[];
    if (this.tab === "overview") {
      // The Thread fact and the Nested section's copy button carry the opened thread (surface.go).
      patchNode(nodes, "facts", (n) => {
        const thread = (n.pairs as { items: { key: string; value?: { spans: { text?: string }[] } }[] }).items.find((p) => p.key === "p-thread");
        const span = thread?.value?.spans[0];
        if (span) span.text = this.threadId;
      });
      patchNode(nodes, "more", (n) => {
        const copy = (n.section as { actions?: { key: string; action: { copy?: string } }[] }).actions?.find((b) => b.key === "more-copy");
        if (copy) copy.action.copy = this.threadId;
      });
      patchNode(nodes, "bar", (n) => {
        const buttons = (n.actions as { buttons: { key: string; label: string }[] }).buttons;
        const click = buttons.find((b) => b.key === "click");
        if (click) click.label = `Click (${String(this.clicks)})`;
        const pin = buttons.find((b) => b.key === "pin");
        if (pin) pin.label = this.pinned ? "Unpin" : "Pin to this thread";
      });
      if (this.failedOnly) patchFailedOnly(nodes);
      patchNode(nodes, "runs", (n) => {
        const row = (n.list as { rows: { key: string; menu?: { items: { key: string; submenu?: { key: string; checked?: boolean }[] }[] } }[] }).rows.find((r) => r.key === "run-2");
        for (const it of row?.menu?.items.find((x) => x.key === "run-2-priority")?.submenu ?? []) {
          if (it.key === `run-2-p-${this.priority}`) it.checked = true;
          else delete it.checked;
        }
      });
    } else if (this.tab === "form") {
      patchNode(nodes, "form-intro", (n) => {
        n.text = { content: this.saved ? `Saved: ${JSON.stringify(this.saved)}` : "Nothing saved yet." };
      });
      patchNode(nodes, "settings", (n) => {
        const form = n.form as { resetToken: string; fields: { key: string; input?: Record<string, unknown> }[] };
        form.resetToken = String(this.resetToken);
        const token = form.fields.find((f) => f.key === "f-token");
        if (token?.input && this.tokenStored) token.input.hasValue = true;
        const rev = form.fields.findIndex((f) => f.key === "f-reviewers");
        if (rev >= 0) form.fields[rev] = reviewersField(stringsOf(this.saved?.reviewers), this.peopleQuery) as (typeof form.fields)[number];
      });
    } else if (this.tab === "assistant") {
      patchNode(nodes, "assistant-thread", (n) => {
        (n.thread as { threadId: string }).threadId = HELLO_THREAD;
      });
    } else if (this.tab === "layout") {
      patchNode(nodes, "layout-thread", (n) => {
        (n.thread as { threadId: string }).threadId = HELLO_THREAD;
      });
      this.patchLayoutFilter(v);
    } else if (this.tab === "run-list") {
      patchRuns(nodes, this.runs);
      const builds = findNode(nodes, "builds");
      if (builds) sortTable(builds, this.buildsSort.column, this.buildsSort.dir);
    } else if (this.tab === "todo") {
      this.todo.patch(nodes, findNode);
    } else if (this.tab === "shell") {
      patchNode(nodes, "clock", (n) => {
        (n.terminal as { terminalId: string }).terminalId = HELLO_TERMINAL;
      });
    } else {
      patchNode(nodes, "log-state", (n) => {
        n.text = { content: this.running ? `Building ${String(this.build)}…` : this.build > 0 ? `Build ${String(this.build)} finished.` : "Idle. Start a build to stream its log." };
      });
      patchNode(nodes, "log-actions", (n) => {
        const start = (n.actions as { buttons: { key: string; busy?: boolean }[] }).buttons.find((b) => b.key === "log-start");
        if (start && this.running) start.busy = true;
      });
      patchNode(nodes, "build-log", (n) => {
        n.log = { ...(n.log as object), title: `build ${String(this.build)}`, ...(this.buildLog ? { text: this.buildLog } : {}) };
      });
    }
    this.show(v);
  }

  /** A new view version: indexed for acts (the last ones kept a while), then published. */
  show(v: Record<string, unknown>): void {
    const now = Date.now();
    const last = this.indexes.get(this.version);
    if (last) last.replaced = now;
    for (const [ver, idx] of this.indexes) if (idx.replaced > 0 && now - idx.replaced > VERSION_GRACE_MS) this.indexes.delete(ver);
    while (this.indexes.size >= MAX_VERSIONS) this.indexes.delete(Math.min(...this.indexes.keys()));
    this.view = v;
    this.version++;
    this.indexes.set(this.version, buildIndex(v));
    this.phase = SurfacePhase.LIVE;
    this.message = "";
    this.publishView();
  }

  /** Publishes the current view, fuzzControl.viewDelayMs later when set (the daemon's coalescing). */
  private publishView(): void {
    const u = this.viewUpdate();
    if (!u) return;
    if (fuzzControl.viewDelayMs > 0) {
      this.timers.push(
        setTimeout(() => {
          this.hub.publish(u);
        }, fuzzControl.viewDelayMs),
      );
    }
    else this.hub.publish(u);
  }

  /**
   * The Layout tab after its toolbar's filter, as the real plugin renders it (plugins/
   * examples/hello/layout.go): the runs that match, the chosen chip, the footer's count and
   * Clear filter, the search's value and reset token. The captured view is unfiltered.
   */
  private patchLayoutFilter(v: Record<string, unknown>): void {
    const f = this.layoutFilter;
    const status = f.status === "" ? "all" : f.status;
    const q = f.query.trim().toLowerCase();
    const states: Record<string, string> = { running: "running", failed: "failed", ok: "ok" };
    type Row = { key: string; title: string; glyph?: { status?: string }; trailing?: string };
    let shown = 0;
    let total = 0;
    patchNode(v.nodes as Node[], "layout-runs", (n) => {
      const list = n.list as { rows: Row[] };
      total = list.rows.length;
      list.rows = list.rows.filter(
        (r) =>
          (status === "all" || states[r.glyph?.status ?? ""] === status) &&
          (q === "" || `${r.title} ${r.trailing ?? ""}`.toLowerCase().includes(q)) &&
          (f.branches.length === 0 || f.branches.includes(r.trailing ?? "")),
      );
      shown = list.rows.length;
    });
    const toolbar = (v.toolbar ?? []) as Node[];
    const footer = (v.footer ?? []) as Node[];
    patchNode(toolbar, "layout-search-form", (n) => {
      const form = n.form as { resetToken?: string; fields: { input?: { value?: string } }[] };
      form.resetToken = String(f.resets);
      const input = form.fields[0]?.input;
      if (input) {
        if (f.query) input.value = f.query;
        else delete input.value;
      }
    });
    patchNode(toolbar, "layout-branch-form", (n) => {
      const form = n.form as { resetToken?: string; fields: unknown[] };
      form.resetToken = String(f.resets);
      form.fields = [branchField(f.branches, f.branchQuery)];
    });
    patchNode(toolbar, "layout-status", (n) => {
      for (const c of (n.chips as { chips: { key: string; selected?: boolean }[] }).chips) {
        if (c.key === `layout-st-${status}`) c.selected = true;
        else delete c.selected;
      }
    });
    patchNode(footer, "layout-count", (n) => {
      (n.text as { content: unknown }).content = `${String(shown)} of ${String(total)} runs`;
    });
    patchNode(footer, "layout-footer-bar", (n) => {
      const clear = (n.actions as { buttons: { key: string; disabled?: boolean }[] }).buttons.find((b) => b.key === "layout-clear");
      if (clear) clear.disabled = status === "all" && q === "" && f.branches.length === 0;
    });
  }

  /** The plugin's surface/act. Throws the plugin's refusal as Aborted, like the daemon. */
  /** `toast` mirrors the hello plugin's: its text is the title, a description goes under it. */
  act(el: DemoAct, values: Record<string, unknown>, toast: (text: string, level?: string, description?: string) => void, viewer = "", value = ""): void {
    if (fuzzControl.failNext.delete(el.key)) throw new ConnectError(`plugin refused: ${el.key} (failnext)`, Code.Aborted);
    if (this.tab === "custom" && this.custom) {
      if (el.op) applyToCustom(this.custom.view, el.op, childListsOf, viewListsOf);
      else if (el.kind === "select" && el.node) this.custom.selected[el.node] = el.key;
      else if (el.kind === "tab" && el.node) this.custom.active[el.node] = el.key;
      else if (el.kind === "tab") this.custom.viewTab = el.key;
      else if (el.kind === "sort" && el.node) {
        const t = findNode(viewListsOf(this.custom.view).flat(), el.node);
        if (t) sortTable(t, el.key, value === "desc" ? "desc" : "asc");
      }
      this.render();
      return;
    }
    switch (`${el.kind}:${el.event}`) {
      case "click:send-hello":
        this.send(HELLO_THREAD, "say hello in one line");
        toast("Sent to the assistant", "success");
        return;
      case "click:ask-main":
        // The act's context: the thread the acting panel shows.
        this.send(viewer || this.threadId, "The hello plugin says hi from its Assistant tab. Answer in one short line.");
        toast("Sent to the thread", "success");
        return;
      case "click:restart-shell":
        break;
      case "tab:tab":
        if (el.node === "runs-tabs") this.runs = { ...this.runs, tab: el.key };
        else this.tab = el.key;
        break;
      case "select:select":
        if (!RUNS.some((r) => runKey(r.n) === el.key)) throw new ConnectError(`plugin refused: no run "${el.key}"`, Code.Aborted);
        this.runs = { ...this.runs, selected: el.key };
        break;
      case "submit:runs-note":
        if (!this.runs.selected) throw new ConnectError("plugin refused: no run chosen", Code.Aborted);
        this.runs = { ...this.runs, notes: { ...this.runs.notes, [this.runs.selected]: typeof values.note === "string" ? values.note.trim() : "" } };
        toast("Note saved", "success", `On build #${String(RUNS.find((r) => runKey(r.n) === this.runs.selected)?.n ?? "")}`);
        break;
      case "check:check":
      case "move:move":
      case "add:add":
      case "edit:edit":
        if (el.op && this.view) this.todo.act(el.op, this.view.nodes as Node[], findNode);
        break;
      case "click:click":
      case "click:refresh":
        this.clicks++;
        break;
      case "click:goto-form":
        this.tab = "form";
        break;
      case "click:pin":
        this.pinned = !this.pinned;
        this.onPin(this.threadId, this.pinned);
        break;
      case "submit:save": {
        const name = typeof values.name === "string" ? values.name.trim() : "";
        if (!name) throw new ConnectError("plugin refused: a name is required", Code.Aborted);
        const saved: Record<string, unknown> = { ...values };
        if ("token" in saved) {
          saved.token = { key: "token", stored: true };
          this.tokenStored = true;
        }
        this.saved = saved;
        toast("Saved", "success");
        break;
      }
      case "click:reset":
        this.saved = null;
        this.resetToken++;
        break;
      case "click:start-log":
        if (!this.running) {
          this.running = true;
          this.build++;
          this.tab = "log";
          this.buildLog = "";
          this.stream(this.build);
        }
        break;
      case "click:clear-log":
        this.buildLog = "";
        break;
      case "submit:layout-filter":
        this.layoutFilter = { ...this.layoutFilter, query: typeof values.q === "string" ? values.q : "" };
        break;
      case "click:layout-status":
        this.layoutFilter = { ...this.layoutFilter, status: el.data ?? "" };
        break;
      case "click:layout-clear":
        this.layoutFilter = { status: "", query: "", resets: this.layoutFilter.resets + 1, branches: [], branchQuery: "" };
        break;
      case "change:layout-branch":
        this.layoutFilter = { ...this.layoutFilter, branches: stringsOf(values.branch) };
        break;
      case "search:search-branches":
        this.layoutFilter = { ...this.layoutFilter, branchQuery: value.trim() };
        break;
      case "search:search-people":
        this.peopleQuery = value.trim();
        break;
      case "click:layout-rerun":
        toast("Build #6 queued again", "success");
        return;
      case "click:stat-filter":
        this.failedOnly = !this.failedOnly;
        break;
      case "click:open-build":
        toast(`Build #${el.data ?? ""}`);
        return;
      case "click:reset-clicks":
        this.clicks = 0;
        break;
      case "click:set-priority":
        this.priority = el.data ?? "normal";
        break;
      case "click:open-log":
        this.tab = "log";
        break;
      case "click:rerun-run":
        toast(`Build #${el.data ?? ""} queued again`, "success");
        return;
      case "click:abort-build":
        toast(`Build #${el.data ?? ""} aborted`, "success");
        return;
      case "sort:sort":
        if (!["b-num", "b-branch", "b-dur"].includes(el.key)) throw new ConnectError(`plugin refused: the builds table does not sort by "${el.key}"`, Code.Aborted);
        this.buildsSort = { column: el.key, dir: value === "desc" ? "desc" : "asc" };
        break;
      case "change:project-changed":
      case "click:stage":
      case "click:open-run":
      case "click:cancel-run":
        return;
      default:
        throw new ConnectError(`plugin refused: the demo does not know ${el.kind} "${el.event}"`, Code.Aborted);
    }
    this.render();
  }

  private stream(build: number): void {
    const steps = ["fetching sources", "compiling 12 packages", "running 48 tests", "ok: 48 passed", "uploading artifacts", "done"];
    steps.forEach((s, i) => {
      this.timers.push(
        setTimeout(
          () => {
            if (this.build !== build) return;
            const text = `[${String(i + 1)}/${String(steps.length)}] ${s}\n`;
            this.buildLog += text;
            this.hub.publish({ update: { case: "append", value: { instance: this.key, version: BigInt(this.version), key: "build-log", text } } });
            if (i === steps.length - 1) {
              this.running = false;
              this.render();
            }
          },
          300 * (i + 1),
        ),
      );
    });
  }

  close(): void {
    for (const t of this.timers) clearTimeout(t);
    this.hub.endAll();
  }
}

/** The backend starter publishes a model and operation keys without nodes. */
export function minimalView(thread: string, openedAt: number, count: number): Record<string, unknown> {
  const actions = count > 0 ? ["count", "reset"] : ["count"];
  const labels = count > 0 ? { count: "Count", reset: "Reset" } : { count: "Count" };
  return {
    page: {
      key: "status", title: "Minimal", packaged: true, model: { thread, opened: new Date(openedAt).toISOString(), count },
      actions, details: { summary: `Count is ${String(count)}`, labels },
    },
    nodes: [],
  };
}

/** The view of a surface other than hello's demo: who it is and where. */
export function simpleView(p: { name: string; version: string }, s: { title: string; icon: string }, thread: string): Record<string, unknown> {
  return {
    header: { icon: s.icon, title: s.title, pill: { label: "Signed in", tone: "ok" }, subline: thread ? `thread ${thread}` : "Per user · applies to new threads" },
    nodes: [
      {
        key: "facts",
        pairs: {
          items: [
            { key: "account", label: "Account", value: "alex.w@acme.com" },
            { key: "env", label: "Environment", value: "Production · read-only" },
            { key: "plugin", label: "Plugin", value: { spans: [{ text: `${p.name} ${p.version}`, mono: true }] } },
          ],
        },
      },
      { key: "bar", actions: { buttons: [{ key: "signout", label: "Sign out", icon: "log-out", style: "destructive", action: { event: "sign-out" } }] } },
    ],
  };
}
