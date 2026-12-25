import { ConnectError } from "@connectrpc/connect";
import { SettingsValidationErrorsSchema, type SettingsSnapshot } from "@/gen/codefoundry/v1/settings_pb";
import type { Backdrop, BackdropPart, Setting, SettingData, SettingGroup, SettingOption, SettingPage, Settings } from "@/pagelib/operations";
import { settingList } from "@/lib/settingList";
import { invokeCommand } from "./command";
import type { DaemonConnection } from "./endpoint";
import { pageFailure } from "./pageFailure";
import { read, WINDOW } from "./reads";

export type SettingTypeView = "string" | "int" | "bool" | "enum" | "path" | "keybinding" | "list";

export interface SettingFieldView {
  key: string;
  title: string;
  description: string;
  group: string;
  type: SettingTypeView;
  enumValues: string[];
  /** Display names parallel to enumValues; empty when the values are shown as they are. */
  enumLabels: string[];
  /** A sentence per option, parallel to enumValues; empty when the options explain themselves. */
  enumDescriptions: string[];
  /** A sample value per option ("" for none), parallel to enumValues; empty when enumDescriptions is. */
  enumExamples: string[];
  /** Values enumValues no longer has, each with the one it reads as now (a model field's retired models); absent or empty for most fields. */
  enumReplaced?: Readonly<Record<string, string>>;
  defaultValue: string;
  restartRequired: boolean;
  min: number;
  max: number;
  placeholder: string;
  /** SettingPageView.id of the page the field shows on. */
  page: string;
  /** SettingSectionView.id within the page. */
  section: string;
  /** Suffix inside a number input ("s", "pt", "%"); "" for none. */
  unit: string;
  /** Key of a bool field; while it is false this field renders indented and dimmed. With dependsOnValue, an enum field's. "" for none. */
  dependsOn: string;
  /** The dependsOn value this field is used with: the page shows it only then, the search dims it otherwise. "" for none. */
  dependsOnValue: string;
  /** Fields of a section sharing a non-empty row render side by side; the first one's description goes under the row. */
  row: string;
}

/** A table of the settings file. */
export interface SettingGroupView {
  id: string;
  title: string;
  description: string;
}

export interface SettingSectionView {
  id: string;
  /** "" for a page's single unnamed section. */
  title: string;
  description: string;
  /** More words the settings search finds a GUI-drawn page's section by (guiPages.ts). */
  keywords?: readonly string[];
}

/** A page (tab) of the settings page; display only, independent of the file's groups. */
export interface SettingPageView {
  id: string;
  title: string;
  description: string;
  sections: SettingSectionView[];
}

export interface SettingsSchemaView {
  /** The file's tables, in file order. */
  groups: SettingGroupView[];
  /** Every field; within a section, in display order. */
  fields: SettingFieldView[];
  /** Pages in display order. */
  pages: SettingPageView[];
}

export interface SettingIssueView {
  key: string;
  message: string;
}

export interface SettingsSnapshotView {
  /** Every field's effective value (defaults included), string-encoded by type (a list as lib/settingList has it). */
  values: Readonly<Record<string, string>>;
  path: string;
  revision: number;
  /** The file does not parse; the last settings that loaded stay in effect (the defaults if none have). */
  loadError: string;
  issues: SettingIssueView[];
  /** restart_required keys changed since the daemon started. */
  restartPending: string[];
}

/** A change the daemon rejected, with one message per key. */
export class SettingsValidationError extends Error {
  constructor(readonly issues: SettingIssueView[]) {
    super(issues.map((i) => `${i.key}: ${i.message}`).join("; "));
  }
}

/** A value as the window keeps it: the text it travels as inside the app (internal/settingvalue), a list as JSON. */
export function settingText(v: SettingData | undefined): string {
  if (v === undefined) return "";
  if (typeof v === "string") return v;
  return Array.isArray(v) ? JSON.stringify(v) : String(v);
}

/** The options' texts of one kind, parallel to the values, or none when no option has one. */
function parallel(options: readonly SettingOption[], of: (o: SettingOption) => string | undefined): string[] {
  return options.some((o) => of(o)) ? options.map((o) => of(o) ?? "") : [];
}

export function toSettingFieldView(f: Setting): SettingFieldView {
  return {
    key: f.key,
    title: f.title || f.key,
    description: f.description ?? "",
    group: f.group,
    type: f.type,
    enumValues: f.options.map((o) => settingText(o.value)),
    enumLabels: parallel(f.options, (o) => o.label),
    enumDescriptions: parallel(f.options, (o) => o.description),
    enumExamples: parallel(f.options, (o) => o.example),
    enumReplaced: Object.fromEntries(f.replaced.map((o) => [settingText(o.value), settingText(o.replacement)])),
    defaultValue: settingText(f.defaultValue),
    restartRequired: f.restartRequired ?? false,
    min: f.min ?? 0,
    max: f.max ?? 0,
    placeholder: f.placeholder ?? "",
    page: f.page,
    section: f.section,
    unit: f.unit ?? "",
    dependsOn: f.dependsOn ?? "",
    // A switch's own value is true: the view has "" for that.
    dependsOnValue: f.dependsOnValue === true ? "" : settingText(f.dependsOnValue),
    row: f.row ?? "",
  };
}

function toGroupView(g: SettingGroup): SettingGroupView {
  return { id: g.id, title: g.title || g.id, description: g.description ?? "" };
}

export function toSettingPageView(p: SettingPage): SettingPageView {
  return {
    id: p.id,
    title: p.title || p.id,
    description: p.description ?? "",
    sections: p.sections.map((s) => ({ id: s.id, title: s.title ?? "", description: s.description ?? "" })),
  };
}

export function toSettingsSnapshotView(s: SettingsSnapshot): SettingsSnapshotView {
  return {
    values: { ...s.values },
    path: s.path,
    revision: Number(s.revision),
    loadError: s.loadError,
    issues: s.issues.map((i) => ({ key: i.key, message: i.message })),
    restartPending: [...s.restartPending],
  };
}

/** What each setting is, from settings.get: the settings page draws it. */
export async function getSettingsSchema(conn?: DaemonConnection): Promise<SettingsSchemaView> {
  const res = await read("settings.get", {}, { conn });
  return { groups: res.groups.map(toGroupView), fields: res.items.map(toSettingFieldView), pages: res.pages.map(toSettingPageView) };
}

/** What a change made: the values of its keys as they are now, a secret's left out, and which of them wait for a restart. */
export interface SettingsChangeView {
  values: Record<string, string>;
  restartPending: string[];
}

/**
 * Applies a partial change ("" resets a key): settings.reset for each key to reset, and
 * settings.set for the rest, as one change where it can. lists are the keys whose value is a
 * list, which the window keeps as JSON and settings.set takes with an item on each line.
 * Throws SettingsValidationError when the daemon rejects values, other errors as they come.
 */
export async function updateSettings(values: Record<string, string>, lists: ReadonlySet<string> = new Set(), conn?: DaemonConnection): Promise<SettingsChangeView> {
  const set = Object.entries(values)
    .filter(([, v]) => v !== "")
    .map(([k, v]) => [k, lists.has(k) ? settingList(v).join("\n") : v] as const);
  const calls: { name: string; args: Record<string, string> }[] = Object.entries(values)
    .filter(([, v]) => v === "")
    .map(([key]) => ({ name: "settings.reset", args: { key } }));
  // Several keys and values go on lines of their own, so a value with lines goes by itself.
  const groups = set.length > 1 && set.some(([, v]) => v.includes("\n")) ? set.map((p) => [p]) : set.length > 0 ? [set] : [];
  for (const g of groups) calls.push({ name: "settings.set", args: { key: g.map(([k]) => k).join("\n"), value: g.map(([, v]) => v).join("\n") } });
  const out: SettingsChangeView = { values: {}, restartPending: [] };
  try {
    for (const { name, args } of calls) {
      const res = await invokeCommand(name, WINDOW, args, conn);
      const now = JSON.parse(res.resultJson) as Settings;
      for (const s of now.items) if (!s.hidden) out.values[s.key] = settingText(s.value);
      out.restartPending = [...new Set([...out.restartPending, ...now.restartPending])];
    }
  } catch (err) {
    if (err instanceof ConnectError) {
      const [detail] = err.findDetails(SettingsValidationErrorsSchema);
      if (detail) throw new SettingsValidationError(detail.errors.map((i) => ({ key: i.key, message: i.message })));
    }
    throw err;
  }
  return out;
}

/** An image in the daemon's backdrops folder (backdrop.list). */
export interface BackdropView {
  /** File name in the folder; appearance.backdrop_file's value that shows it. */
  name: string;
  size: number;
  /** Pixel size from the header; 0 when unknown. */
  width: number;
  height: number;
  /** When it was added (ms since the epoch); 0 when unknown. */
  addedAt: number;
}

function toBackdropView(b: Backdrop): BackdropView {
  return {
    name: b.name,
    size: b.size,
    width: b.width ?? 0,
    height: b.height ?? 0,
    addedAt: b.addedAt ? Date.parse(b.addedAt) : 0,
  };
}

/** The backdrop images, oldest first. */
export async function listBackdrops(conn?: DaemonConnection): Promise<BackdropView[]> {
  return (await read("backdrop.list", {}, { conn })).items.map(toBackdropView);
}

/**
 * Copies the picture at an absolute path into the backdrops folder and selects it
 * (appearance.backdrop = custom). A refusal (not an image, over 24 MiB, gone) is a
 * ConnectError whose rawMessage is for the user.
 */
export async function importBackdrop(path: string, conn?: DaemonConnection): Promise<BackdropView> {
  const res = await invokeCommand("backdrop.import", WINDOW, { path }, conn);
  return toBackdropView(JSON.parse(res.resultJson) as Backdrop);
}

/** Deletes a backdrop image; the daemon falls back to forest when it was the one shown. */
export async function removeBackdrop(name: string, conn?: DaemonConnection): Promise<void> {
  await invokeCommand("backdrop.remove", WINDOW, { name }, conn);
}

/** A base64 text's bytes. */
function bytesOf(base64: string): Uint8Array {
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/**
 * A backdrop image's bytes, read a part at a time, or null when it is gone (or not an image).
 * Other failures throw.
 */
export async function readBackdrop(name: string, conn?: DaemonConnection): Promise<{ data: Uint8Array; mimeType: string } | null> {
  const parts: Uint8Array[] = [];
  let mimeType = "";
  try {
    for (let offset: number | undefined = 0; offset !== undefined; ) {
      const part: BackdropPart = await read("backdrop.read", { name, offset }, { conn });
      parts.push(part.contents !== undefined ? bytesOf(part.contents) : new TextEncoder().encode(part.text ?? ""));
      mimeType ||= part.mime ?? "";
      offset = part.next;
    }
  } catch (err) {
    const code = pageFailure(err).code;
    if (code === "not-found" || code === "invalid") return null;
    throw err;
  }
  const data = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    data.set(p, at);
    at += p.length;
  }
  return { data, mimeType };
}
