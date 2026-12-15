/**
 * A surface view's acting elements and form fields, as the daemon indexes one version of a
 * view (internal/store/plugin surface_act.go buildIndex, list_rows.go indexRowOps,
 * surface_table.go, surface_search.go) and checks an act against it (find, values,
 * withChange, coerceField, rowOpValue, sortValue, searchQuery). GetSurface's element list
 * and PluginService.Act read it; the hello demo then gets the act as the plugin would.
 */
import { Code, ConnectError } from "@connectrpc/connect";

type Json = Record<string, unknown>;
type Node = Json & { key: string };

/** ui.Action. */
export interface UiAction {
  event?: string;
  command?: { name: string; args?: Record<string, string>; yes?: boolean };
  openUrl?: string;
  copy?: string;
  data?: string;
}

/** One acting element of a view (element). */
export interface Element {
  key: string;
  kind: string;
  label: string;
  /** The enclosing form's key. */
  form: string;
  /** Undefined for a tab, a select, a sort or a row act. */
  action?: UiAction;
  /** A change's or search's field name. */
  field: string;
  /** A node tab's tabs node, a select's master-detail, a sort's table, a row act's list. */
  node: string;
  /** A sort's direction when the act names none. */
  sort: string;
  /** A move's list rows. */
  rows?: string[];
}

interface FieldInfo {
  key: string;
  name: string;
  form: string;
  control: string;
  store: string;
  min: string;
  max: string;
}

/** What Act needs of one view version (actionIndex). */
export interface ActionIndex {
  elements: Map<string, Element>;
  order: string[];
  fields: FieldInfo[];
  /** Row acts by "<kind>\0<key>", in the view's order. */
  ops: Map<string, Element>;
  opOrder: string[];
  /** When a newer version came (0 for the current one). */
  replaced: number;
}

const ROW_OPS = ["check", "move", "add", "edit"];

function invalid(msg: string): ConnectError {
  return new ConnectError(`invalid argument: ${msg}`, Code.InvalidArgument);
}

/** Go's %q of a string. */
function q(s: string): string {
  return JSON.stringify(s);
}

/** ui.Node.Children. */
export function childLists(n: Node): Node[][] {
  const lists = (x: unknown): Node[] => (Array.isArray(x) ? (x as Node[]) : []);
  const o = n as Record<string, Json | undefined>;
  if (o.section) return [lists(o.section.children)];
  if (o.columns) return ((o.columns.items as Json[] | undefined) ?? []).map((c) => lists(c.children));
  if (o.pane) return [lists(o.pane.children)];
  if (o.grid) return ((o.grid.items as Json[] | undefined) ?? []).map((c) => lists(c.children));
  if (o.group) return [lists(o.group.items)];
  if (o.container) return [lists(o.container.children)];
  if (o.masterDetail) return [lists(o.masterDetail.detail)];
  if (o.tabs) return [lists(o.tabs.children)];
  return [];
}

/** ui.View.NodeLists: the toolbar, the body, the footer. */
export function viewLists(v: Json): Node[][] {
  return [v.toolbar, v.nodes, v.footer].filter((l): l is Node[] => Array.isArray(l));
}

/** walkView: every node, parents before their children. */
function walkView(v: Json, fn: (n: Node) => void): void {
  const walk = (nodes: Node[]) => {
    for (const n of nodes) {
      fn(n);
      for (const c of childLists(n)) walk(c);
    }
  };
  for (const l of viewLists(v)) walk(l);
}

interface MenuItem {
  key?: string;
  label?: string;
  action?: UiAction;
  separator?: boolean;
  submenu?: MenuItem[];
}

/** Menu.AllItems: the items and their submenus' items, separators left out. */
function menuItems(m: unknown): MenuItem[] {
  const items = (m as { items?: MenuItem[] } | undefined)?.items ?? [];
  const out: MenuItem[] = [];
  for (const it of items) {
    if (it.separator) continue;
    out.push(it);
    for (const sub of it.submenu ?? []) if (!sub.separator) out.push(sub);
  }
  return out;
}

/** kindOf: an event's kind is the one given; a command's "command", a link's "open_url", else "copy". */
function kindOf(a: UiAction | undefined, event: string): string {
  if (!a) return "";
  if (a.event) return event;
  if (a.command) return "command";
  if (a.openUrl) return "open_url";
  return "copy";
}

/** element.actionName. */
export function actionName(e: Element): string {
  if (e.kind === "tab") return "tab";
  if (e.kind === "select") return "select";
  if (ROW_OPS.includes(e.kind)) return e.kind;
  if (e.kind === "sort") return "sort";
  const a = e.action;
  if (!a) return "";
  if (a.event) return a.event;
  if (a.command) return a.command.name;
  if (a.openUrl) return a.openUrl;
  return "copy";
}

function el(key: string, kind: string, label: string, extra: Partial<Element> = {}): Element {
  return { key, kind, label, form: "", field: "", node: "", sort: "", ...extra };
}

interface TableColumn {
  key: string;
  label?: string;
  sortable?: boolean;
  sortFirst?: string;
}

/** ui.Inline on the wire: a string, or {text, spans}. */
type Inline = string | { text?: string; spans?: { text?: string }[] };

interface TableRow {
  key: string;
  /** ui.Cell: an Inline alone, or {value, glyph, pill, meter} (table.go Cell.UnmarshalJSON). */
  cells?: Record<string, Inline | { value?: Inline }>;
  action?: UiAction;
  actions?: Button[];
  menu?: unknown;
}

interface Button {
  key: string;
  label?: string;
  action?: UiAction;
  menu?: unknown;
}

/** tableRowLabel: the first cell with text, else the row's key. */
function tableRowLabel(columns: TableColumn[], r: TableRow): string {
  for (const c of columns) {
    const cell = r.cells?.[c.key];
    if (cell === undefined) continue;
    const v: Inline | undefined = typeof cell === "string" || !("value" in cell) ? (cell as Inline) : cell.value;
    if (v === undefined) continue;
    const s = (typeof v === "string" ? v : (v.text ?? "") + (v.spans ?? []).map((x) => x.text ?? "").join("")).trim();
    if (s) return s;
  }
  return r.key;
}

/** buildIndex: the view's acting elements and fields, then its row acts. */
export function buildIndex(v: Json): ActionIndex {
  const idx: ActionIndex = { elements: new Map(), order: [], fields: [], ops: new Map(), opOrder: [], replaced: 0 };
  const add = (e: Element) => {
    if (e.key === "" || idx.elements.has(e.key)) return;
    idx.elements.set(e.key, e);
    idx.order.push(e.key);
  };
  const page = v.page as { actions?: string[]; details?: { labels: Record<string, string> } } | undefined;
  if (page?.details) {
    for (const key of page.actions ?? []) add(el(key, "click", page.details.labels[key] ?? key, { action: { event: key } }));
    return idx;
  }
  const menu = (m: unknown) => {
    for (const it of menuItems(m)) if (it.action) add(el(it.key ?? "", kindOf(it.action, "click"), it.label ?? "", { action: it.action }));
  };
  const buttons = (bs: Button[] | undefined, form: string) => {
    for (const b of bs ?? []) {
      if (b.action) add(el(b.key, kindOf(b.action, "click"), b.label ?? "", { form, action: b.action }));
      menu(b.menu);
    }
  };
  type Field = {
    key: string;
    name?: string;
    label?: string;
    fieldset?: { fields?: Field[] };
    input?: { kind?: string; store?: string; min?: string; max?: string };
    select?: { multiple?: boolean; search?: { key: string; event: string } };
    toggle?: unknown;
    change?: UiAction;
  };
  const fields = (fs: Field[] | undefined, form: string) => {
    for (const f of fs ?? []) {
      if (f.fieldset) {
        fields(f.fieldset.fields, form);
        continue;
      }
      const fi: FieldInfo = { key: f.key, name: f.name ?? "", form, control: "", store: "", min: "", max: "" };
      if (f.input && f.input.kind === "secret") Object.assign(fi, { control: "secret", store: f.input.store ?? "" });
      else if (f.input && f.input.kind === "date") Object.assign(fi, { control: "date", min: f.input.min ?? "", max: f.input.max ?? "" });
      else if (f.input) fi.control = "text";
      else if (f.select?.multiple) fi.control = "multiselect";
      else if (f.select) fi.control = "select";
      else if (f.toggle) fi.control = "toggle";
      idx.fields.push(fi);
      if (f.change?.event) add(el(f.key, "change", f.label ?? "", { form, action: f.change, field: f.name ?? "" }));
      const s = f.select?.search;
      if (s) add(el(s.key, "search", f.label ?? "", { form, action: { event: s.event }, field: f.name ?? "" }));
    }
  };
  const header = v.header as { actions?: Button[]; menu?: unknown } | undefined;
  if (header) {
    buttons(header.actions, "");
    menu(header.menu);
  }
  for (const t of (v.tabs as { items?: { key: string; label?: string }[] } | undefined)?.items ?? []) add(el(t.key, "tab", t.label ?? ""));
  type Row = { key: string; title?: string; action?: UiAction; actions?: Button[]; menu?: unknown };
  const rows = (rs: Row[] | undefined, selectIn: string) => {
    for (const r of rs ?? []) {
      if (r.action) add(el(r.key, kindOf(r.action, "click"), r.title ?? "", { action: r.action }));
      else if (selectIn) add(el(r.key, "select", r.title ?? "", { node: selectIn }));
      buttons(r.actions, "");
      menu(r.menu);
    }
  };
  walkView(v, (n) => {
    const o = n as Record<string, Json | undefined>;
    if (o.list) rows(o.list.rows as Row[] | undefined, "");
    else if (o.masterDetail) {
      rows((o.masterDetail.list as { rows?: Row[] } | undefined)?.rows, n.key);
      const e = o.masterDetail.emptyDetail as { actions?: Button[] } | undefined;
      if (e) buttons(e.actions, "");
    } else if (o.tabs) {
      for (const t of (o.tabs.items as { key: string; label?: string }[] | undefined) ?? []) add(el(t.key, "tab", t.label ?? "", { node: n.key }));
    } else if (o.chips) {
      for (const c of (o.chips.chips as { key: string; label?: string; action?: UiAction }[] | undefined) ?? []) if (c.action) add(el(c.key, kindOf(c.action, "click"), c.label ?? "", { action: c.action }));
    } else if (o.stats) {
      for (const c of (o.stats.cards as { key: string; label?: string; action?: UiAction }[] | undefined) ?? []) if (c.action) add(el(c.key, kindOf(c.action, "click"), c.label ?? "", { action: c.action }));
    } else if (o.bars) {
      for (const b of (o.bars.bars as { key: string; title?: string; action?: UiAction }[] | undefined) ?? []) if (b.action) add(el(b.key, kindOf(b.action, "click"), b.title ?? "", { action: b.action }));
    } else if (o.table) {
      const t = o.table as { columns?: TableColumn[]; sort?: { column?: string; dir?: string }; rows?: TableRow[]; groups?: { rows?: TableRow[] }[] };
      const columns = t.columns ?? [];
      for (const c of columns) {
        if (!c.sortable) continue;
        const next = t.sort?.column === c.key ? (t.sort.dir === "desc" ? "asc" : "desc") : c.sortFirst === "desc" ? "desc" : "asc";
        add(el(c.key, "sort", c.label || c.key, { node: n.key, sort: next }));
      }
      const all = t.groups && t.groups.length > 0 ? t.groups.flatMap((g) => g.rows ?? []) : (t.rows ?? []);
      for (const r of all) {
        if (r.action) add(el(r.key, kindOf(r.action, "click"), tableRowLabel(columns, r), { action: r.action }));
        buttons(r.actions, "");
        menu(r.menu);
      }
    } else if (o.actions) buttons(o.actions.buttons as Button[] | undefined, "");
    else if (o.notice) buttons(o.notice.actions as Button[] | undefined, "");
    else if (o.empty) buttons(o.empty.actions as Button[] | undefined, "");
    else if (o.section) buttons(o.section.actions as Button[] | undefined, "");
    else if (o.terminal) buttons(o.terminal.actions as Button[] | undefined, "");
    else if (o.form) {
      const f = o.form as { fields?: Field[]; submit?: Button; secondary?: Button[] };
      fields(f.fields, n.key);
      if (f.submit?.action) add(el(f.submit.key, kindOf(f.submit.action, "submit"), f.submit.label ?? "", { form: n.key, action: f.submit.action }));
      buttons(f.secondary, n.key);
    }
  });
  // indexRowOps.
  const addOp = (e: Element) => {
    const k = `${e.kind}\0${e.key}`;
    if (e.key === "" || idx.ops.has(k)) return;
    idx.ops.set(k, e);
    idx.opOrder.push(k);
  };
  walkView(v, (n) => {
    const l = n.list as { add?: { placeholder?: string }; checkable?: boolean; reorderable?: boolean; rows?: (Row & { editable?: boolean })[] } | undefined;
    if (!l) return;
    if (l.add) addOp(el(n.key, "add", l.add.placeholder ?? "", { node: n.key }));
    const keys = l.reorderable ? (l.rows ?? []).map((r) => r.key) : [];
    for (const r of l.rows ?? []) {
      if (l.checkable) addOp(el(r.key, "check", r.title ?? "", { node: n.key }));
      if (l.reorderable) addOp(el(r.key, "move", r.title ?? "", { node: n.key, rows: keys }));
      if (r.editable) addOp(el(r.key, "edit", r.title ?? "", { node: n.key }));
    }
  });
  return idx;
}

/** SurfaceElements: the elements, then the row acts, as GetSurface lists them. */
export function surfaceElements(idx: ActionIndex): { key: string; kind: string; action: string; label: string; form: string; args: Record<string, string>; node: string; yes?: boolean }[] {
  const out = idx.order.map((k) => {
    const e = idx.elements.get(k) as Element;
    return { key: e.key, kind: e.kind, action: actionName(e), label: e.label, form: e.form, args: { ...(e.action?.command?.args ?? {}) }, node: e.node, ...(e.action?.command?.yes === true && { yes: true }) };
  });
  for (const k of idx.opOrder) {
    const e = idx.ops.get(k) as Element;
    out.push({ key: e.key, kind: e.kind, action: e.kind, label: e.label, form: "", args: {}, node: e.node });
  }
  return out;
}

/** find: by key (a row act's when the action names its kind), else by action name. */
export function findElement(idx: ActionIndex, key: string, action: string): Element {
  if (key !== "") {
    if (ROW_OPS.includes(action)) {
      const op = idx.ops.get(`${action}\0${key}`);
      if (op) return op;
    }
    const e = idx.elements.get(key);
    if (!e) throw invalid(`no acting element ${q(key)} in the view`);
    if (action !== "" && action !== actionName(e)) throw invalid(`element ${q(key)}'s action is ${q(actionName(e))}, not ${q(action)}`);
    return e;
  }
  if (action === "") throw invalid("name the element (key) or its action");
  const found = idx.order.map((k) => idx.elements.get(k) as Element).filter((e) => actionName(e) === action && e.kind !== "tab" && e.kind !== "select" && e.kind !== "sort");
  if (found.length === 0) throw invalid(`no element acts ${q(action)} in the view`);
  if (found.length === 1) return found[0] as Element;
  throw invalid(`${String(found.length)} elements act ${q(action)} (${found.map((e) => e.key).join(", ")}): pass a key`);
}

/** rowOpValue: what the plugin gets for a row act's value. */
export function rowOpValue(e: Element, value: string | undefined): unknown {
  if (value === undefined) throw invalid(`a ${e.kind} act needs a value`);
  if (e.kind === "check") {
    const b = parseBool(value);
    if (b === undefined) throw invalid(`a check's value is true or false, not ${q(value)}`);
    return b;
  }
  if (e.kind === "move") {
    if (value === e.key || (value !== "" && !(e.rows ?? []).includes(value))) throw invalid(`a move's value is "" (first) or the key of another row of list ${q(e.node)}, not ${q(value)}`);
    return value;
  }
  const t = value.trim();
  if (t === "") throw invalid("the text is empty");
  if (/[\r\n]/.test(t)) throw invalid("the text is one line");
  if (Array.from(t).length > MAX_ROW_TEXT) throw invalid(`the text is over ${String(MAX_ROW_TEXT)} characters`);
  return t;
}

/** ui.MaxRowText. */
const MAX_ROW_TEXT = 200;
/** ui.SearchMinChars and ui.MaxSearchQuery (MaxLabel). */
const SEARCH_MIN = 2;
const SEARCH_MAX = 200;
/** ui.MaxActValues. */
export const MAX_ACT_VALUES = 64 << 10;

/** sortValue: the client's direction, or the header's next. */
export function sortDir(e: Element, value: string | undefined): string {
  if (value === undefined || value === "") return e.sort;
  if (value === "asc" || value === "desc") return value;
  throw invalid(`a sort's value is asc or desc, not ${q(value)}`);
}

/** searchQuery: trimmed, within the bounds. */
export function searchQuery(value: string | undefined): string {
  if (value === undefined) throw invalid("a search carries its query as the value");
  const t = value.trim();
  const n = Array.from(t).length;
  if (n < SEARCH_MIN) throw invalid(`a search's query is at least ${String(SEARCH_MIN)} characters`);
  if (n > SEARCH_MAX) throw invalid(`a search's query is at most ${String(SEARCH_MAX)} characters`);
  return t;
}

/** strconv.ParseBool. */
function parseBool(s: string): boolean | undefined {
  if (["1", "t", "T", "TRUE", "true", "True"].includes(s)) return true;
  if (["0", "f", "F", "FALSE", "false", "False"].includes(s)) return false;
  return undefined;
}

/** coerceValue and coerceField's date check. */
function coerceField(f: FieldInfo, v: unknown): unknown {
  switch (f.control) {
    case "toggle":
      if (typeof v === "boolean") return v;
      if (typeof v === "string") {
        const b = parseBool(v);
        if (b === undefined) throw new Error("want true or false");
        return b;
      }
      throw new Error("want a boolean");
    case "multiselect":
      if (Array.isArray(v)) {
        if (!v.every((x) => typeof x === "string")) throw new Error("want a list of strings");
        return v;
      }
      if (typeof v === "string") return v === "" ? [] : v.split(",");
      throw new Error("want a list of strings");
  }
  if (typeof v !== "string") throw new Error("want a string");
  if (f.control !== "date" || v === "") return v;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) throw new Error(`${JSON.stringify(v.slice(0, 40))} is not an ISO date (YYYY-MM-DD)`);
  if (f.min && v < f.min) throw new Error(`${v} is before ${f.min}`);
  if (f.max && v > f.max) throw new Error(`${v} is after ${f.max}`);
  return v;
}

/**
 * values: the act's values checked against the fields it may send (its form's, or every
 * field for a click outside a form; secrets only with a submit). Returns them with the
 * secret fields to store.
 */
export function actValues(idx: ActionIndex, e: Element, input: Record<string, unknown> | undefined): { values: Record<string, unknown>; stores: Record<string, string> } {
  const values: Record<string, unknown> = {};
  const stores: Record<string, string> = {};
  if (!input || Object.keys(input).length === 0) return { values, stores };
  const allowed = new Map<string, FieldInfo>();
  for (const f of idx.fields) {
    if (f.name === "" || (e.form !== "" && f.form !== e.form)) continue;
    if (f.control === "secret" && e.kind !== "submit") continue;
    allowed.set(f.name, f);
  }
  for (const [name, v] of Object.entries(input)) {
    const f = allowed.get(name);
    if (!f) throw invalid(`${q(name)} is not a field this action sends`);
    try {
      values[name] = coerceField(f, v);
    } catch (err) {
      throw invalid(`field ${q(name)}: ${(err as Error).message}`);
    }
    if (f.control === "secret" && f.store) stores[name] = f.store;
  }
  return { values, stores };
}

/** withChange: a change's value under its field's name, unless the values carry it. */
export function withChange(idx: ActionIndex, e: Element, value: string, values: Record<string, unknown>): Record<string, unknown> {
  if (e.kind !== "change" || e.field === "" || e.field in values) return values;
  const f = idx.fields.find((x) => x.name === e.field && x.form === e.form && x.control !== "secret");
  if (!f) return values;
  try {
    return { ...values, [e.field]: coerceField(f, value) };
  } catch (err) {
    throw invalid(`field ${q(e.field)}: ${(err as Error).message}`);
  }
}
