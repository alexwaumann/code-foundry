/**
 * Plugins (docs/notes/plugins-1-core.md … plugins-5-gui.md) mapped to view models: the
 * plugin list (PluginService.List, the EventService plugin source), a surface's updates
 * (PluginService.WatchSurface), acts, logs and the session environment. The only file that
 * uses the generated plugin types.
 *
 * A surface's view is JSON end to end (SurfaceView.view_json, validated and re-encoded by
 * the daemon). The types below mirror pluginsdk/ui's JSON exactly: lowerCamel names,
 * short enum strings, empty fields left out, an Inline that is plain text as a bare
 * string, and a node as `{key, <kind>: {…}}`.
 */
import { base64Encode } from "@bufbuild/protobuf/wire";
import { fromJsonString, type JsonObject } from "@bufbuild/protobuf";
import {
  PluginIndexRelation,
  PluginInstallPhase,
  PluginService,
  PluginState,
  SurfacePhase,
  InstallPluginResponseSchema,
  type BrowsePluginsResponse,
  type CallFrontendResponse,
  type Plugin,
  type PluginHostNeed,
  type PluginIndexEntry,
  type PluginInstallProgress,
  type PluginRegistry,
  type PluginEnvironment,
  type PluginEvent,
  type PluginLogLine,
  type PluginSecret,
  type SurfaceUpdate,
  type FrontendPage,
  type PageAssets,
} from "@/gen/codefoundry/v1/plugin_pb";
import { toUiContext, type UiContextView } from "./command";
import type { BarsData, StatsData } from "./pluginCharts";
import type { TableData } from "./pluginTable";
import { daemon, type DaemonConnection } from "./endpoint";
import { streamedFailure, type PageFailure } from "./pageFailure";
import { HEARTBEAT, type Heartbeat } from "./stream";
import { ms } from "./timestamp";

// ---------------------------------------------------------------------------------------
// The view model (pluginsdk/ui)

/** Text, pill and notice colour. "" is neutral; "ok" (emerald) shows in pills, status glyphs and stat figures only. */
export type Tone = "" | "muted" | "attention" | "error" | "ok";
/** A step's or a row's state, drawn as a dot or an icon. */
export type Status = "" | "ok" | "failed" | "attention" | "running" | "pending" | "skipped" | "off";
export type TimeStyle = "relative" | "elapsed" | "countdown";

/** A moment the host formats and ticks (RFC 3339). */
export interface TimeSpan {
  at: string;
  style?: TimeStyle;
}

/** A fixed length the host formats like an elapsed time. */
export interface DurationSpan {
  ms: number;
}

/** One piece of an Inline: text, a ticking time or a duration. */
export interface Span {
  text?: string;
  time?: TimeSpan;
  duration?: DurationSpan;
  tone?: Tone;
  mono?: boolean;
  strong?: boolean;
  /** An http(s) link the host opens. */
  url?: string;
  /** A tooltip (a link's, in place of its URL). */
  hint?: string;
}

/** Text that may mix tones, links and times: a bare string when it is plain text. */
export type Inline = string | { text?: string; spans?: Span[] };

export interface Pill {
  label: string;
  tone?: Tone;
  /** A tooltip. */
  hint?: string;
}

export interface Glyph {
  status?: Status;
  /** A kebab lucide name (others draw a circle). */
  icon?: string;
  tone?: Tone;
  /** A tooltip; a status without one shows the status in words. */
  hint?: string;
}

export interface CommandRef {
  name: string;
  args?: Record<string, string>;
  /** The plugin's yes to the question the command asks first. */
  yes?: boolean;
}

/** What an element does: an event to the plugin, a command, a URL to open or text to copy. */
export interface ViewAction {
  event?: string;
  command?: CommandRef;
  openUrl?: string;
  copy?: string;
  data?: string;
}

export type ButtonStyle = "muted" | "outline" | "attention" | "destructive" | "link";

export interface ViewButton {
  key: string;
  label: string;
  icon?: string;
  style?: ButtonStyle;
  action?: ViewAction;
  disabled?: boolean;
  /** Plugin-owned pending. */
  busy?: boolean;
  iconOnly?: boolean;
  /** A tooltip with what is not on screen; an icon-only button shows it under its label. */
  hint?: string;
  /** The button opens this menu instead of acting (a "Rebuild ▾"); never with an action. */
  menu?: ViewMenu;
}

/**
 * One entry of a plugin menu (pluginsdk/ui MenuItem): an action item, a one-level
 * submenu, or a separator ({separator: true}). Text only. `group` makes an action item
 * one of a one-pick group (adjacent items), `checked` the picked one.
 */
export interface ViewMenuItem {
  key?: string;
  label?: string;
  action?: ViewAction;
  submenu?: ViewMenuItem[];
  separator?: boolean;
  disabled?: boolean;
  danger?: boolean;
  group?: string;
  checked?: boolean;
}

/** A menu a row's ⋯ and right-click, the header's ⋯ or a menu button opens. */
export interface ViewMenu {
  items: ViewMenuItem[];
}

export interface ViewHeader {
  icon?: string;
  title?: string;
  trailing?: Inline;
  pill?: Pill;
  subline?: Inline;
  sublineIcon?: string;
  actions?: ViewButton[];
  tabTitle?: string;
  /** The header's overflow: a ⋯ after its actions. */
  menu?: ViewMenu;
}

export interface ViewTab {
  key: string;
  label: string;
  badge?: Pill;
}

export interface ViewTabs {
  items: ViewTab[];
  active: string;
}

export interface TextData {
  content: Inline;
  size?: "" | "sm" | "lg";
  copyable?: boolean;
}

export interface MarkdownData {
  source: string;
}

export interface Pair {
  key: string;
  label: string;
  value?: Inline;
  pill?: Pill;
  copyable?: boolean;
}

export interface PairsData {
  items: Pair[];
}

export interface Row {
  key: string;
  glyph?: Glyph;
  title: string;
  titleMeta?: Inline;
  pill?: Pill;
  line2?: Inline;
  trailing?: Inline;
  actions?: ViewButton[];
  action?: ViewAction;
  selected?: boolean;
  /** The row's ⋯ (on hover and focus) and right-click menu; a narrow row folds its actions into it. */
  menu?: ViewMenu;
  /** A checkable list's row is ticked (components/plugin/rows.ts). */
  checked?: boolean;
  /** The title can be renamed in place. */
  editable?: boolean;
}

export interface ListData {
  rows?: Row[];
  glyphStyle?: "dot" | "icon";
  dense?: boolean;
  emptyText?: string;
  /** Interactive rows (components/plugin/rows.ts): a checkbox per row, drag to reorder, an add input. */
  checkable?: boolean;
  reorderable?: boolean;
  add?: ListAdd;
}

/** A list's add-row input: above the rows unless `bottom`. */
export interface ListAdd {
  placeholder?: string;
  bottom?: boolean;
}

export interface Chip {
  key: string;
  label: string;
  status?: Status;
  meta?: Inline;
  selected?: boolean;
  action?: ViewAction;
  /** A tooltip. */
  hint?: string;
}

export interface ChipsData {
  chips: Chip[];
}

export interface LogLine {
  text: string;
  tone?: Tone;
}

export interface LogData {
  text?: string;
  lines?: LogLine[];
  noFollow?: boolean;
  rows?: number;
  wrap?: boolean;
  truncated?: boolean;
  title?: string;
  /** Parse SGR escapes (colours, bold, dim, italic, underline); drop every other escape. */
  ansi?: boolean;
}

export interface ActionsData {
  buttons: ViewButton[];
  align?: "start" | "end";
}

export interface ProgressData {
  /** 0..1; absent: indeterminate. */
  value?: number;
  label?: string;
  meta?: Inline;
  tone?: Tone;
}

export interface NoticeData {
  tone?: Tone;
  title?: string;
  body?: Inline;
  detail?: string;
  icon?: string;
  actions?: ViewButton[];
}

export interface EmptyData {
  glyph?: Glyph;
  title?: string;
  body?: Inline;
  actions?: ViewButton[];
}

export interface SectionData {
  title?: string;
  meta?: Inline;
  pill?: Pill;
  actions?: ViewButton[];
  collapsible?: boolean;
  collapsed?: boolean;
  card?: boolean;
  tone?: Tone;
  stale?: boolean;
  children: ViewNode[];
}

export interface InputControl {
  kind?: "text" | "secret" | "multiline" | "number" | "date";
  value?: string;
  placeholder?: string;
  maxLength?: number;
  pattern?: string;
  patternMessage?: string;
  mono?: boolean;
  hasValue?: boolean;
  store?: string;
  /** A multi-line input's height in text rows. */
  rows?: number;
  /** Send the change event as the user types, once they pause. */
  live?: boolean;
  /** A date's bounds, ISO dates. */
  min?: string;
  max?: string;
}

export interface SelectOption {
  key: string;
  value: string;
  label: string;
  description?: Inline;
  disabled?: boolean;
  /** A picker's: the heading the option is listed under. */
  group?: string;
  /** A picker's: muted text at the row's end. */
  detail?: string;
  /** A picker's: one or two initials on a colour picked from the value. */
  avatar?: string;
  /** A picker's: a lucide icon name. */
  icon?: string;
}

/** A picker's search (pluginsdk/ui Search): the act a query goes out with, and the plugin's answer. */
export interface SelectSearch {
  key: string;
  event: string;
  placeholder?: string;
  /** The query `results` answer (the plugin echoes the search act's value). */
  query?: string;
  results?: SelectOption[];
}

export type OptionsSource = "projects" | "threads";

export interface SelectControl {
  options?: SelectOption[];
  value?: string[];
  multiple?: boolean;
  style?: "dropdown" | "list";
  placeholder?: string;
  optionsSource?: OptionsSource;
  /** A picker: options the plugin searches as the user types (components/plugin/picker.ts). */
  search?: SelectSearch;
}

export interface ToggleControl {
  value: boolean;
}

export interface FieldsetControl {
  label?: string;
  hint?: Inline;
  error?: string;
  fields: Field[];
}

export interface Field {
  key: string;
  name?: string;
  label?: string;
  description?: Inline;
  error?: string;
  required?: boolean;
  disabled?: boolean;
  change?: ViewAction;
  input?: InputControl;
  select?: SelectControl;
  toggle?: ToggleControl;
  fieldset?: FieldsetControl;
}

export interface FormNodeData {
  fields: Field[];
  submit?: ViewButton;
  secondary?: ViewButton[];
  error?: string;
  busy?: boolean;
  resetToken?: string;
}

/**
 * A thread, terminal or pane node's height: "auto" (the default), "fill" (the rest of its
 * box: the nearest pane with a px or fill height, else the surface's scroll area) or pixels.
 */
export type NodeHeight = "auto" | "fill" | number;

/** The plugin's own Claude thread, inline: the thread view and (unless readOnly) its composer. */
export interface ThreadData {
  threadId: string;
  readOnly?: boolean;
  placeholder?: string;
  height?: NodeHeight;
}

/** The plugin's own terminal, inline, with "Open in a tab" and up to 2 buttons of the plugin's. */
export interface TerminalData {
  terminalId: string;
  /** Text rows (4..60, default 16) when height is "auto". */
  rows?: number;
  title?: string;
  height?: NodeHeight;
  actions?: ViewButton[];
}

/** One column of a columns node: a weight (1..6, absent = 1) or a fixed width in px, and its nodes. */
export interface ColumnData {
  key: string;
  weight?: number;
  width?: number;
  children: ViewNode[];
}

/**
 * 2 to 4 columns side by side where they fit (components/plugin/layout.ts), else degraded:
 * "stack" (the default: in order, one under another) or "first" (only the first column).
 */
export interface ColumnsData {
  items: ColumnData[];
  collapse?: "stack" | "first";
}

/** A box of nodes with its own height and scroll (noScroll cuts instead); minHeight in px. */
export interface PaneData {
  height?: NodeHeight;
  minHeight?: number;
  noScroll?: boolean;
  children: ViewNode[];
}

/** One cell of a grid: its nodes and a span (1..2, absent = 1; at most the grid's column count). */
export interface GridItemData {
  key: string;
  span?: number;
  children: ViewNode[];
}

/**
 * Items in as many equal columns as fit the grid's width, at least minWidth px each
 * (160..480, absent = 240), at most 6 (components/plugin/layout.ts gridColumns); one column
 * stacks them like the list around it.
 */
export interface GridData {
  minWidth?: number;
  items: GridItemData[];
}

/** A hairline, or a hairline either side of a centred label. */
export interface DividerData {
  label?: string;
}

/** Extra space between neighbours: size px (4..64, absent = 12); flex grows to the free height of its box. */
export interface SpacerData {
  size?: number;
  flex?: boolean;
}

/** Text, chips, actions and progress nodes on one line, 8 px apart, wrapping unless noWrap. */
export interface GroupData {
  items: ViewNode[];
  align?: "start" | "center" | "end" | "between";
  noWrap?: boolean;
}

/**
 * Caps its nodes' width and centres them: "narrow" at most 680 px, "wide" 1080 px, "full"
 * (absent) no cap (components/plugin/layout.ts containerMaxWidth).
 */
export interface ContainerData {
  width?: "narrow" | "wide" | "full";
  children: ViewNode[];
}

/**
 * A list beside the detail of its chosen row (components/plugin/nodes/MasterDetailNode):
 * side by side where the node is at least listWidth (200..400, absent = 280) + 12 + 320 px
 * wide, else the list alone and the detail alone under a back button. `selected` is ""
 * (absent) or a row's key; a row without an action sends a "select" act. `emptyDetail` is
 * the detail side while nothing is selected; a new `resetToken` shows the list again.
 */
export interface MasterDetailData {
  list: ListData;
  selected?: string;
  detail: ViewNode[];
  listWidth?: number;
  emptyDetail?: EmptyData;
  resetToken?: string;
}

/** A node's own tab strip over the active tab's nodes (2..8 tabs; a switch is a "tab" act naming the node). */
export interface TabsNodeData extends ViewTabs {
  children: ViewNode[];
}

/** Each node kind's data, by the JSON field that names the kind. */
export interface NodeData {
  text: TextData;
  markdown: MarkdownData;
  pairs: PairsData;
  list: ListData;
  chips: ChipsData;
  log: LogData;
  actions: ActionsData;
  progress: ProgressData;
  notice: NoticeData;
  empty: EmptyData;
  section: SectionData;
  form: FormNodeData;
  thread: ThreadData;
  terminal: TerminalData;
  columns: ColumnsData;
  pane: PaneData;
  grid: GridData;
  divider: DividerData;
  spacer: SpacerData;
  group: GroupData;
  container: ContainerData;
  masterDetail: MasterDetailData;
  tabs: TabsNodeData;
  stats: StatsData;
  bars: BarsData;
  table: TableData;
}

export type NodeKind = keyof NodeData;

/** The kinds this GUI knows, in pluginsdk/ui's order. */
export const NODE_KINDS: readonly NodeKind[] = ["text", "markdown", "pairs", "list", "chips", "log", "actions", "progress", "notice", "empty", "section", "form", "thread", "terminal", "columns", "pane", "grid", "divider", "spacer", "group", "container", "masterDetail", "tabs", "stats", "bars", "table"];

/** A body node: a key unique in the view and exactly one kind field. */
export type ViewNode = { key: string } & Partial<NodeData>;

/** An optional custom body for a panel, checked by pluginsdk/ui.Page. */
export interface PluginPage {
  /** Host recovery controls for a UI 2 backend. */
  details?: { summary?: string; labels: Record<string, string>; requests?: string[] };
  preferencesId?: string;
  packaged?: boolean;
  // Only the daemon can attach a package to a streamed view.
  bundle?: { packageSession?: string; backgroundOwner?: string; entry: string; assets: Record<string, { mime: string; data: string }>; events: string[]; reads?: string[]; commands?: string[] };
  key: string;
  title: string;
  html: string;
  model?: unknown;
  actions?: string[];
}

/**
 * One version of a surface's view: the header, tabs, and the active tab's toolbar, body
 * nodes and footer. The toolbar and footer are strips pinned around the scrolling body
 * (components/plugin/ToolbarBar, FooterBar): up to 6 text, chips, actions, progress or
 * form nodes each; absent when the plugin sends none.
 */
export interface PluginViewModel {
  page?: PluginPage;
  header?: ViewHeader;
  tabs?: ViewTabs;
  toolbar?: ViewNode[];
  nodes: ViewNode[];
  footer?: ViewNode[];
}

/** Which of a view's node lists: the toolbar, the body or the footer. */
export type ViewList = "toolbar" | "nodes" | "footer";

/** The view's node lists in order (pluginsdk/ui View.NodeLists). Every walk over a view starts here, then goes through childLists. */
export const VIEW_LISTS: readonly ViewList[] = ["toolbar", "nodes", "footer"];

/** Every top-level node of the view: the toolbar's, the body's and the footer's. */
export function viewNodes(v: PluginViewModel): ViewNode[] {
  return VIEW_LISTS.flatMap((l) => v[l] ?? []);
}

/** A node's kind (its one kind field), or null for a node this GUI does not know. */
export function nodeKind(n: ViewNode): NodeKind | null {
  for (const k of NODE_KINDS) if (n[k] !== undefined) return k;
  return null;
}

/**
 * The node lists a node holds (a section's children, each column's, a pane's, each grid
 * item's, a group's items, a container's, a master-detail's detail, a tabs node's
 * children), in order; empty for any other node. Every walk over a view's nodes goes
 * through this (from each of VIEW_LISTS).
 */
export function childLists(n: ViewNode): readonly (readonly ViewNode[])[] {
  if (n.section) return [n.section.children];
  if (n.columns) return n.columns.items.map((c) => c.children);
  if (n.pane) return [n.pane.children];
  if (n.grid) return n.grid.items.map((it) => it.children);
  if (n.group) return [n.group.items];
  if (n.container) return [n.container.children];
  if (n.masterDetail) return [n.masterDetail.detail];
  if (n.tabs) return [n.tabs.children];
  return [];
}

/**
 * The draft scope a node adds for the nodes it holds (docs/notes/plugins-layout-4-master-detail.md):
 * a tabs node its active tab, a master-detail its selected row, so a form's drafts are kept
 * per node tab and per selected row as they are per view tab; "" for any other node. A
 * form's scope is the view's active tab followed by the scopes of the nodes around it.
 */
export function nodeScope(n: ViewNode): string {
  if (n.tabs) return `\u0001${n.key}=${n.tabs.active}`;
  if (n.masterDetail) return `\u0001${n.key}=${n.masterDetail.selected ?? ""}`;
  return "";
}

/** A node with its lists replaced (same order and count as childLists gives). */
export function withChildLists(n: ViewNode, lists: readonly (readonly ViewNode[])[]): ViewNode {
  const list = (i: number, old: ViewNode[]) => (lists[i] as ViewNode[] | undefined) ?? old;
  if (n.section) return { ...n, section: { ...n.section, children: list(0, n.section.children) } };
  if (n.columns) {
    // A column whose list did not change keeps its identity.
    const items = n.columns.items.map((c, i) => (list(i, c.children) === c.children ? c : { ...c, children: list(i, c.children) }));
    return { ...n, columns: { ...n.columns, items } };
  }
  if (n.pane) return { ...n, pane: { ...n.pane, children: list(0, n.pane.children) } };
  if (n.grid) {
    const items = n.grid.items.map((it, i) => (list(i, it.children) === it.children ? it : { ...it, children: list(i, it.children) }));
    return { ...n, grid: { ...n.grid, items } };
  }
  if (n.group) return { ...n, group: { ...n.group, items: list(0, n.group.items) } };
  if (n.container) return { ...n, container: { ...n.container, children: list(0, n.container.children) } };
  if (n.masterDetail) return { ...n, masterDetail: { ...n.masterDetail, detail: list(0, n.masterDetail.detail) } };
  if (n.tabs) return { ...n, tabs: { ...n.tabs, children: list(0, n.tabs.children) } };
  return n;
}

/** Parses a view's JSON; null when it is not a view (no nodes array). */
export function parseView(json: string): PluginViewModel | null {
  try {
    const v = JSON.parse(json) as unknown;
    if (typeof v !== "object" || v === null || !Array.isArray((v as { nodes?: unknown }).nodes)) return null;
    return v as PluginViewModel;
  } catch {
    return null;
  }
}

/** An Inline's spans: a bare string is one text span. */
export function inlineSpans(v: Inline | undefined): Span[] {
  if (v === undefined) return [];
  if (typeof v === "string") return v ? [{ text: v }] : [];
  if (v.spans && v.spans.length > 0) return v.spans;
  return v.text ? [{ text: v.text }] : [];
}

/** An Inline as plain text (copy, titles): times and durations as their raw values. */
export function inlineText(v: Inline | undefined): string {
  return inlineSpans(v)
    .map((s) => s.text ?? (s.duration ? `${String(Math.round(s.duration.ms / 1000))}s` : (s.time?.at ?? "")))
    .join("");
}

// ---------------------------------------------------------------------------------------
// Plugins

export type PluginStateView = "disabled" | "starting" | "running" | "crashed" | "stopping" | "stopped" | "failed" | "unknown";

const pluginStates: Record<PluginState, PluginStateView> = {
  [PluginState.UNSPECIFIED]: "unknown",
  [PluginState.DISABLED]: "disabled",
  [PluginState.STARTING]: "starting",
  [PluginState.RUNNING]: "running",
  [PluginState.CRASHED]: "crashed",
  [PluginState.STOPPING]: "stopping",
  [PluginState.STOPPED]: "stopped",
  [PluginState.FAILED]: "failed",
};

export interface PluginCommandView {
  name: string;
  title: string;
  description: string;
}

/** One manifest surface. Availability is its show command's (the commands store). */
export interface PluginSurfaceView {
  /** Optional host view this UI 2 panel can provide. */
  provides?: string;
  id: string;
  title: string;
  /** A kebab lucide name. */
  icon: string;
  /** global, thread, project, worktree or pr. */
  scope: string;
  when: string;
  /** plugin.<plugin>.show.<id>. */
  showCommand: string;
  /** The panel surface kind and ShowView stem: plugin.<plugin>.<id>. */
  kind: string;
}

export interface PluginView {
  /** Its open tabs keep their subscriptions while hidden (an enabled page-only plugin that declares background.active). */
  backgroundTabs?: boolean;
  name: string;
  displayName: string;
  version: string;
  description: string;
  state: PluginStateView;
  enabled: boolean;
  dev: boolean;
  devPath: string;
  dir: string;
  lastError: string;
  issues: string[];
  /** When the user agreed to add it; null when never. */
  consentedAtMs: number | null;
  needsConsent: boolean;
  consentText: string;
  pid: number;
  startedAtMs: number | null;
  nextRestartAtMs: number | null;
  restarts: number;
  commands: PluginCommandView[];
  surfaces: PluginSurfaceView[];
  logPath: string;
  /** Where `plugin install` got the package; null for one put in the plugins folder by hand. */
  install: PluginInstallView | null;
  /** A registry lists a newer version (updateVersion, from updateRegistry). */
  updateAvailable: boolean;
  updateVersion: string;
  updateRegistry: string;
  /** A newer version its source lists that needs a newer Code Foundry: no update (updateAvailable stays false). */
  heldUpdate: HostNeedView | null;
  /** Its wake sources (manifest wakes): name and title. A snooze can wait on one (docs/notes/snooze-until-event.md). */
  wakes: { name: string; title: string }[];
}

/** A plugin version this Code Foundry is too old for (PluginHostNeed): versions without a leading v. */
export interface HostNeedView {
  /** The plugin's version on offer. */
  version: string;
  /** The oldest Code Foundry it runs on. */
  minHostVersion: string;
  /** This Code Foundry's version. */
  hostVersion: string;
}

function toHostNeed(n: PluginHostNeed | undefined): HostNeedView | null {
  return n ? { version: n.version, minHostVersion: n.minHostVersion, hostVersion: n.hostVersion } : null;
}

export function toPluginView(p: Plugin): PluginView {
  return {
    backgroundTabs: p.backgroundTabs,
    name: p.name,
    displayName: p.displayName || p.name,
    version: p.version,
    description: p.description,
    state: pluginStates[p.state],
    enabled: p.enabled,
    dev: p.dev,
    devPath: p.devPath,
    dir: p.dir,
    lastError: p.lastError,
    issues: [...p.issues],
    consentedAtMs: ms(p.consentedAt),
    needsConsent: p.needsConsent,
    consentText: p.consentText,
    pid: p.pid,
    startedAtMs: ms(p.startedAt),
    nextRestartAtMs: ms(p.nextRestartAt),
    restarts: p.restarts,
    commands: p.commands.map((c) => ({ name: c.name, title: c.title, description: c.description })),
    surfaces: p.surfaces.map((s) => ({ id: s.id, provides: s.provides, title: s.title, icon: s.icon, scope: s.scope, when: s.when, showCommand: s.showCommand, kind: s.kind })),
    logPath: p.logPath,
    install: p.install
      ? { kind: p.install.kind, source: p.install.source, version: p.install.version, sha256: p.install.sha256, installedAtMs: ms(p.install.installedAt) }
      : null,
    updateAvailable: p.updateAvailable,
    updateVersion: p.updateVersion,
    updateRegistry: p.updateRegistry,
    heldUpdate: toHostNeed(p.heldUpdate),
    wakes: p.wakes.map((w) => ({ name: w.name, title: w.title })),
  };
}

/** One item of the plugin source (EventService) or PluginService.Watch. */
export type PluginEventView =
  | { kind: "snapshot"; plugins: PluginView[] }
  | { kind: "updated"; plugin: PluginView }
  | { kind: "removed"; name: string }
  /** Availability may have changed: re-list commands. */
  | { kind: "availability"; epoch: number }
  /** A step of an install or update (docs/notes/plugins-7-registry.md). */
  | { kind: "install-progress"; progress: InstallProgressView }
  /** The registries' merged index changed: Browse again. */
  | { kind: "registry"; epoch: number };

export function toPluginEventView(ev: PluginEvent): PluginEventView | null {
  const e = ev.event;
  switch (e.case) {
    case "snapshot":
      return { kind: "snapshot", plugins: e.value.plugins.map(toPluginView) };
    case "updated":
      return { kind: "updated", plugin: toPluginView(e.value) };
    case "removedName":
      return { kind: "removed", name: e.value };
    case "availabilityEpoch":
      return { kind: "availability", epoch: Number(e.value) };
    case "installProgress":
      return { kind: "install-progress", progress: toInstallProgress(e.value) };
    case "registryEpoch":
      return { kind: "registry", epoch: Number(e.value) };
    default:
      return null;
  }
}

export interface PluginLogLineView {
  seq: number;
  timeMs: number | null;
  /** stderr, log or host. */
  source: string;
  level: string;
  text: string;
}

function toLogLine(l: PluginLogLine): PluginLogLineView {
  return { seq: Number(l.seq), timeMs: ms(l.time), source: l.source, level: l.level, text: l.text };
}

/** Where the daemon keeps plugins: the packages, and the parent of each plugin's data dir (<dataDir>/<name>). */
export interface PluginDirsView {
  pluginsDir: string;
  dataDir: string;
}

/** The daemon's plugin directories (PluginService.List; "" from a daemon that does not say). */
export async function pluginDirs(signal?: AbortSignal, conn: DaemonConnection = daemon): Promise<PluginDirsView> {
  const c = await conn.client(PluginService);
  const res = await c.list({}, { signal });
  return { pluginsDir: res.pluginsDir, dataDir: res.dataDir };
}

/** Every installed plugin with its manifest's surfaces (PluginService.List), for a window without the event stream. */
export async function listPlugins(signal?: AbortSignal, conn: DaemonConnection = daemon): Promise<PluginView[]> {
  const c = await conn.client(PluginService);
  const res = await c.list({}, { signal });
  return res.plugins.map(toPluginView);
}

/** A secret a plugin keeps in the Keychain: its name and when it was set; never its value. */
/** Metadata only. The receiving plugin cannot approve its own request. */
export interface SecretShareView {
  id: string;
  owner: string;
  key: string;
  recipient: string;
  access: "read" | "replace";
  decision: "pending" | "allowed" | "denied";
}

export async function listSecretShares(signal: AbortSignal, conn: DaemonConnection = daemon): Promise<SecretShareView[]> {
  const c = await conn.client(PluginService);
  const { shares } = await c.listSecretShares({}, { signal, timeoutMs: 15000 });
  return shares.map(({ id, owner, key, recipient, access, decision }): SecretShareView => {
    if (!id || !owner || !key || !recipient || (access !== "read" && access !== "replace") ||
        (decision !== "pending" && decision !== "allowed" && decision !== "denied")) {
      throw new Error("Unrecognized credential request. Update Code Foundry to review it.");
    }
    return { id, owner, key, recipient, access, decision };
  });
}

export async function decideSecretShare(id: string, allow: boolean, conn: DaemonConnection = daemon): Promise<void> {
  const c = await conn.client(PluginService);
  await c.decideSecretShare({ id, allow }, { timeoutMs: 15000 });
}

export interface PluginSecretView {
  key: string;
  serviceOrigin?: string;
  updatedAtMs: number | null;
}

export function toSecretView(s: PluginSecret): PluginSecretView {
  return { key: s.key, updatedAtMs: ms(s.updatedAt), ...(s.serviceOrigin && { serviceOrigin: s.serviceOrigin }) };
}

/** A plugin's secrets, names only (PluginService.ListSecrets), sorted by name. */
export async function listPluginSecrets(name: string, signal?: AbortSignal, conn: DaemonConnection = daemon): Promise<PluginSecretView[]> {
  const c = await conn.client(PluginService);
  const res = await c.listSecrets({ name }, { signal });
  return res.secrets.map(toSecretView).sort((a, b) => a.key.localeCompare(b.key));
}

/** The tail of a plugin's log and the log file's path. */
export async function pluginLogs(name: string, lines = 200, signal?: AbortSignal, conn: DaemonConnection = daemon): Promise<{ lines: PluginLogLineView[]; path: string }> {
  const c = await conn.client(PluginService);
  const res = await c.logs({ name, lines }, { signal });
  return { lines: res.lines.map(toLogLine), path: res.path };
}

/** What one plugin adds to new Claude threads, as applied. */
export interface PluginEnvironmentView {
  plugin: string;
  /** The variables' names: the daemon never sends a value (a plugin may push a secret). */
  env: string[];
  pathPrepend: string[];
  addDirs: string[];
  /** Empty: every project. */
  projects: string[];
  noProject: boolean;
  issues: string[];
  updatedAtMs: number | null;
}

function toEnvironment(e: PluginEnvironment): PluginEnvironmentView {
  return {
    plugin: e.plugin,
    env: e.env.map((v) => v.key),
    pathPrepend: [...e.pathPrepend],
    addDirs: [...e.addDirs],
    projects: [...e.projects],
    noProject: e.noProject,
    issues: [...e.issues],
    updatedAtMs: ms(e.updatedAt),
  };
}

/** Every plugin's contribution to new threads (PluginService.Environment, all plugins). */
export async function pluginEnvironments(signal?: AbortSignal, conn: DaemonConnection = daemon): Promise<PluginEnvironmentView[]> {
  const c = await conn.client(PluginService);
  const res = await c.environment({ name: "" }, { signal });
  return res.environments.map(toEnvironment);
}

// ---------------------------------------------------------------------------------------
// Surfaces

/** The instance's host-side phase. */
export type SurfacePhaseView = "opening" | "live" | "not-responding" | "plugin-down" | "failed";

const phases: Record<SurfacePhase, SurfacePhaseView> = {
  [SurfacePhase.UNSPECIFIED]: "opening",
  [SurfacePhase.OPENING]: "opening",
  [SurfacePhase.LIVE]: "live",
  [SurfacePhase.NOT_RESPONDING]: "not-responding",
  [SurfacePhase.PLUGIN_DOWN]: "plugin-down",
  [SurfacePhase.FAILED]: "failed",
};

/** A plugin toast's level (pluginsdk's ToastSuccess…ToastError); attention is the app's warning. */
export type ToastLevel = "success" | "info" | "attention" | "error";
const toastLevels: readonly string[] = ["success", "info", "attention", "error"] satisfies ToastLevel[];

/** One update of WatchSurface. */
export type SurfaceUpdateView =
  | { kind: "state"; instance: string; phase: SurfacePhaseView; message: string; pluginState: PluginStateView }
  /** view null: the JSON did not parse (never from a sane daemon). */
  | { kind: "view"; instance: string; version: number; view: PluginViewModel | null; hostRendered: boolean }
  | { kind: "append"; instance: string; version: number; key: string; text: string; lines: LogLine[] }
  /** `text` is the toast's title; `description`, when the plugin sent one, goes under it. */
  | { kind: "toast"; instance: string; level: ToastLevel; text: string; description?: string };

function documentAssets(p: FrontendPage | PageAssets) {
  const html = p.files[p.entry];
  if (html?.mime !== "text/html") return;
  const assets: Record<string, { mime: string; data: string }> = {};
  for (const [path, asset] of Object.entries(p.files)) {
    if (asset.mime !== "text/html") assets[path] = { mime: asset.mime, data: base64Encode(asset.data) };
  }
  return { html: new TextDecoder().decode(html.data), bundle: { entry: p.entry, assets, events: [] as string[] } };
}

function packagedPage(p: FrontendPage): PluginPage | undefined {
  const doc = documentAssets(p);
  if (!doc) return;
  return {
    key: p.entry, title: "Page", html: doc.html,
    model: JSON.parse(p.contextJson) as unknown, actions: p.actions,
    bundle: { ...doc.bundle, packageSession: p.packageSession, backgroundOwner: p.backgroundOwner, events: p.events, reads: p.reads, commands: p.commands },
  };
}

export async function requestPageBackend(req: {
  instance: string; binding: string; version: number; name: string; inputJson: string;
}, signal: AbortSignal) {
  const c = await daemon.client(PluginService);
  const { dataJson } = await c.requestPageBackend({ ...req, version: BigInt(req.version) }, { signal, timeoutMs: 15000 });
  return { ok: true, data: JSON.parse(dataJson) as unknown };
}

export interface FrontendCall {
  instance: string; binding: string; version: number; command: string; argsJson: string; readOnly: boolean;
  /** For a read: the fields of the result that are wanted. Without any it is all of it. */
  select?: string[];
  /** The page's yes to the question the command asks first. */
  yes?: boolean;
  /** For a read that nobody needs yet: the daemon keeps the answer for the next of the same, and this one has no data. */
  prefetch?: boolean;
}

/** What an action of a page did, the same for a plugin's page and a trusted HTML file. */
export type PageReply = ReturnType<typeof pageReply>;
export type PageQuestion = NonNullable<PageReply["question"]>;

/** With a question nothing has run yet. That and the handover are for the window, never for the page. */
export function pageReply({ message, dataJson, exitCode, asked, confirmation, handover }: CallFrontendResponse) {
  const question = confirmation && {
    id: confirmation.id, title: confirmation.title, message: confirmation.message,
    label: confirmation.label, caller: confirmation.caller, tone: confirmation.tone,
    ...(confirmation.thread && { thread: {
      repo: confirmation.thread.repo, number: confirmation.thread.number,
      operation: confirmation.thread.operation, task: confirmation.thread.task,
    } }),
  };
  const to = handover?.value;
  return {
    ok: true, message, data: dataJson ? JSON.parse(dataJson) as unknown : null, exitCode, asked,
    ...(question && { question }),
    ...(to?.case && { handover: { to: to.case, text: to.value } }),
  };
}

export async function callFrontend(req: FrontendCall, signal: AbortSignal, answer?: { confirmationId: string; approved: boolean }) {
  const c = await daemon.client(PluginService);
  return pageReply(await c.callFrontend({
    ...req, version: BigInt(req.version), interactive: !req.readOnly, ...answer,
  }, { signal, timeoutMs: 15000 }));
}

/** A page's own values and what all pages of its surface share, as JSON ("" for none). With
 * `change`, one of them is written instead: `state` replaced, the members of `shared` merged. */
export async function pagePreferences(instance: string, preferencesId: string, change: { state?: string; shared?: string } = {}, signal?: AbortSignal): Promise<{ state: string; shared: string }> {
  const c = await daemon.client(PluginService);
  const { stateJson, sharedJson } = await c.pagePreferences({ instance, preferencesId, stateJson: change.state, sharedJson: change.shared }, { signal });
  return { state: stateJson, shared: sharedJson };
}

/** An error a page did not catch, as a line of plain text. `failed`: it ended the page. */
export interface PageErrorReport { message: string; failed: boolean; count: number }

/** Tells the daemon all that went wrong in the document on screen, for the plugin's log and the CLI. None: it is a new one. */
export async function reportPageErrors(page: { instance: string; preferencesId: string; version: number }, errors: readonly PageErrorReport[]): Promise<void> {
  const c = await daemon.client(PluginService);
  await c.reportPageErrors({ ...page, version: BigInt(page.version), errors: [...errors] }, { timeoutMs: 15000 });
}

export type ResourceResultView = { ok: true; data: unknown } | ({ ok: false } & PageFailure);

export async function* watchFrontendResource(req: {
  instance: string; binding: string; version: number; resource: string; argsJson: string; select?: string[];
}, signal: AbortSignal): AsyncGenerator<ResourceResultView | Heartbeat> {
  const c = await daemon.client(PluginService);
  for await (const msg of c.watchFrontendResource({ ...req, version: BigInt(req.version) }, { signal })) {
    if (msg.heartbeat) yield HEARTBEAT;
    else if (msg.error) yield streamedFailure(msg);
    else yield { ok: true, data: JSON.parse(msg.dataJson) as unknown };
  }
}

export interface FrontendEventView { event: unknown; snapshot: boolean }

export async function getFrontendSnapshot(instance: string, version: number, binding: string, source: string, signal: AbortSignal): Promise<unknown[]> {
  const c = await daemon.client(PluginService);
  const result = await c.getFrontendSnapshot({ instance, version: BigInt(version), binding, source }, { signal });
  return result.eventsJson.map((event) => JSON.parse(event) as unknown);
}

export async function* watchFrontendEvents(instance: string, version: number, source: string, signal: AbortSignal): AsyncGenerator<FrontendEventView | Heartbeat> {
  const c = await daemon.client(PluginService);
  for await (const msg of c.watchFrontendEvents({ instance, version: BigInt(version), source }, { signal })) {
    if (msg.heartbeat) yield HEARTBEAT;
    else yield { event: JSON.parse(msg.eventJson) as unknown, snapshot: msg.snapshot };
  }
}

export function toSurfaceUpdateView(u: SurfaceUpdate, previous?: PluginPage): SurfaceUpdateView | Heartbeat | null {
  const e = u.update;
  switch (e.case) {
    case "state":
      return { kind: "state", instance: e.value.instance, phase: phases[e.value.phase], message: e.value.message, pluginState: pluginStates[e.value.pluginState] };
    case "view": {
      const view = parseView(e.value.viewJson);
      if (view && e.value.frontend) {
        const page = packagedPage(e.value.frontend);
        if (page) view.page = page;
      } else if (view?.page?.packaged) {
        // Only the stream can supply files. Keep the executable's model
        // and action list fresh while reusing the mounted document.
        const doc = e.value.pageAssets ? documentAssets(e.value.pageAssets) : previous?.packaged && previous;
        if (doc && doc.bundle && !e.value.hostRendered) {
          view.page.html = doc.html;
          view.page.bundle = doc.bundle;
        } else {
          delete view.page;
        }
      }
      if (view?.page && e.value.preferencesId) view.page.preferencesId = e.value.preferencesId;
      return { kind: "view", instance: e.value.instance, version: Number(e.value.version), view, hostRendered: e.value.hostRendered };
    }
    case "append":
      return {
        kind: "append",
        instance: e.value.instance,
        version: Number(e.value.version),
        key: e.value.key,
        text: e.value.text,
        lines: e.value.lines.map((l) => (l.tone ? { text: l.text, tone: l.tone as Tone } : { text: l.text })),
      };
    case "toast":
      return {
        kind: "toast",
        instance: e.value.instance,
        level: toastLevels.includes(e.value.level) ? (e.value.level as ToastLevel) : "info",
        text: e.value.text,
        ...(e.value.description ? { description: e.value.description } : {}),
      };
    case "heartbeat":
      return HEARTBEAT;
    default:
      return null;
  }
}

/** Which surface, for which context (the scope's part of it is what the daemon reads). */
export interface SurfaceRefView {
  /** Saved item or PR scope. The daemon validates this against the manifest. */
  target?: string;
  plugin: string;
  surface: string;
  context: UiContextView;
  /** In place of the context: the key of an instance the daemon already has (<plugin>/<surface>/<scope id>). */
  instance?: string;
}

/** Holds a surface instance open, yielding its updates (HEARTBEAT for heartbeats). */
export async function* watchSurface(ref: SurfaceRefView, signal: AbortSignal, conn: DaemonConnection = daemon): AsyncGenerator<SurfaceUpdateView | Heartbeat> {
  const c = await conn.client(PluginService);
  // Never reuse files across subscriptions, including reconnects.
  let previous: PluginPage | undefined;
  for await (const u of c.watchSurface({ ref: { plugin: ref.plugin, surface: ref.surface, context: toUiContext(ref.context), instance: ref.instance ?? "", target: ref.target ?? "" } }, { signal })) {
    const v = toSurfaceUpdateView(u, previous);
    if (v && v !== HEARTBEAT && v.kind === "view") previous = v.view?.page;
    if (v) yield v;
  }
}

/** A form value: text and selects are strings, toggles booleans, multiple selects lists. */
export type FieldValue = string | boolean | string[];

export interface ActRequestView {
  instance: string;
  /** The view version acted on. */
  version: number;
  /** The element's key. */
  key: string;
  /** The act's kind for a list row's act (check, move, add, edit), the row (or list) having several, or a table's sort. */
  action?: string;
  /** A change's value. */
  value?: string;
  values?: Readonly<Record<string, FieldValue>>;
  /** The acting panel's context: the plugin learns which thread a click came from. */
  context?: UiContextView;
}

/** Sends a user's act on an element to the plugin; rejects with the plugin's message. */
export async function actOnSurface(req: ActRequestView, conn: DaemonConnection = daemon): Promise<number> {
  const c = await conn.client(PluginService);
  const values: JsonObject | undefined = req.values && Object.keys(req.values).length > 0 ? { ...req.values } : undefined;
  const res = await c.act({
    instance: req.instance,
    version: BigInt(req.version),
    key: req.key,
    ...(req.action ? { action: req.action } : {}),
    ...(req.value !== undefined ? { value: req.value } : {}),
    ...(values ? { values } : {}),
    ...(req.context ? { context: toUiContext(req.context) } : {}),
  });
  return Number(res.version);
}

// ---------------------------------------------------------------------------------------
// Registries (docs/notes/plugins-7-registry.md): Browse, install progress

/** Where an installed package came from. */
export interface PluginInstallView {
  /** registry, github, path or bundled. */
  kind: string;
  /** The registry's URL, owner/repo, or the linked folder. */
  source: string;
  version: string;
  sha256: string;
  installedAtMs: number | null;
}

export type InstallPhaseView = "resolving" | "downloading" | "verifying" | "extracting" | "installing" | "done" | "failed" | "unknown";

const installPhases: Record<PluginInstallPhase, InstallPhaseView> = {
  [PluginInstallPhase.UNSPECIFIED]: "unknown",
  [PluginInstallPhase.RESOLVING]: "resolving",
  [PluginInstallPhase.DOWNLOADING]: "downloading",
  [PluginInstallPhase.VERIFYING]: "verifying",
  [PluginInstallPhase.EXTRACTING]: "extracting",
  [PluginInstallPhase.INSTALLING]: "installing",
  [PluginInstallPhase.DONE]: "done",
  [PluginInstallPhase.FAILED]: "failed",
};

/** One step of an install: phase, the daemon's words (or the failure), bytes downloaded. */
export interface InstallProgressView {
  /** What was asked for: a registry name, owner/repo or a folder. */
  ref: string;
  /** The plugin, once resolved (else ""). */
  name: string;
  version: string;
  phase: InstallPhaseView;
  message: string;
  bytes: number;
}

export function toInstallProgress(p: PluginInstallProgress): InstallProgressView {
  return { ref: p.ref, name: p.name, version: p.version, phase: installPhases[p.phase], message: p.message, bytes: Number(p.bytes) };
}

/** One registry's state after the last read. */
export interface RegistryView {
  url: string;
  fetchedAtMs: number | null;
  cached: boolean;
  /** The last fetch's failure ("" when it worked). */
  error: string;
  plugins: number;
  issues: string[];
}

function toRegistry(r: PluginRegistry): RegistryView {
  return { url: r.url, fetchedAtMs: ms(r.fetchedAt), cached: r.cached, error: r.error, plugins: r.plugins, issues: [...r.issues] };
}

/** A plugin a registry lists (its latest version) and what is installed of it. */
export interface IndexEntryView {
  /** Shipped with this app and restorable without a download. */
  bundled?: boolean;
  name: string;
  displayName: string;
  description: string;
  /** The source repository, owner/name on github.com ("" when the entry has none). */
  repo: string;
  version: string;
  /** The registry listing it. */
  registry: string;
  /** There is a build for this machine. */
  available: boolean;
  /** The installed version, null when it is not installed. */
  installedVersion: string | null;
  /** The daemon's decision of what the row offers: Install only when not-installed, Update only when update. */
  relation: EntryRelation;
  /** Where the installed plugin came from, short ("127.0.0.1:8765/index.json", "o/repo"); set only for other-source. */
  installedFrom: string;
  /** This Code Foundry is too old for version: neither Install nor Update is offered, whatever relation says. */
  needsHost: HostNeedView | null;
}

/**
 * How an entry stands to the installed plugin of its name (PluginIndexRelation): not
 * installed; installed (or updatable) from this entry's own source; a dev link; or
 * installed from another source, which this entry neither installs over nor updates.
 */
export type EntryRelation = "not-installed" | "installed" | "update" | "dev" | "other-source";

const entryRelations: Record<PluginIndexRelation, EntryRelation> = {
  [PluginIndexRelation.UNSPECIFIED]: "not-installed",
  [PluginIndexRelation.NOT_INSTALLED]: "not-installed",
  [PluginIndexRelation.INSTALLED]: "installed",
  [PluginIndexRelation.UPDATE]: "update",
  [PluginIndexRelation.DEV]: "dev",
  [PluginIndexRelation.OTHER_SOURCE]: "other-source",
};

export function toIndexEntry(e: PluginIndexEntry): IndexEntryView {
  return {
    name: e.name,
    displayName: e.displayName || e.name,
    description: e.description,
    repo: e.repo,
    version: e.version,
    registry: e.registry,
    bundled: e.bundled,
    available: e.available,
    installedVersion: e.installed ? e.installed.version : null,
    relation: entryRelations[e.relation],
    installedFrom: e.installedFrom,
    needsHost: toHostNeed(e.needsHost),
  };
}

/** Every registry's plugins merged by name, the registries' states, and this machine's platform. */
export interface BrowseView {
  entries: IndexEntryView[];
  registries: RegistryView[];
  platform: string;
}

export function toBrowse(r: BrowsePluginsResponse): BrowseView {
  return { entries: r.entries.map(toIndexEntry), registries: r.registries.map(toRegistry), platform: r.platform };
}

/** PluginService.Browse: from each registry's cache (1 h) unless refresh. */
export async function browsePlugins(refresh = false, signal?: AbortSignal, conn: DaemonConnection = daemon): Promise<BrowseView> {
  const c = await conn.client(PluginService);
  return toBrowse(await c.browse({ refresh }, { signal }));
}

/** What plugin.install's result JSON (an InstallPluginResponse) says of the plugin now. */
export interface InstallOutcomeView {
  bundled: boolean;
  name: string;
  version: string;
  changed: boolean;
  enabled: boolean;
  needsConsent: boolean;
}

export function installOutcome(resultJson: string): InstallOutcomeView | null {
  try {
    const r = fromJsonString(InstallPluginResponseSchema, resultJson, { ignoreUnknownFields: true });
    return { bundled: r.kind === "bundled", name: r.plugin?.name ?? "", version: r.version, changed: r.changed, enabled: r.plugin?.enabled ?? false, needsConsent: r.plugin?.needsConsent ?? false };
  } catch {
    return null;
  }
}
