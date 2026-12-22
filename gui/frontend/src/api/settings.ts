import { Code, ConnectError } from "@connectrpc/connect";
import {
  SettingType,
  SettingsService,
  SettingsValidationErrorsSchema,
  type Backdrop,
  type SettingField,
  type SettingGroup,
  type SettingPage,
  type SettingsSnapshot,
} from "@/gen/codefoundry/v1/settings_pb";
import { daemon, type DaemonConnection } from "./endpoint";
import { ms } from "./timestamp";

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

/** An Update the daemon rejected, with one message per key. */
export class SettingsValidationError extends Error {
  constructor(readonly issues: SettingIssueView[]) {
    super(issues.map((i) => `${i.key}: ${i.message}`).join("; "));
  }
}

const typeMap: Record<SettingType, SettingTypeView> = {
  [SettingType.UNSPECIFIED]: "string",
  [SettingType.STRING]: "string",
  [SettingType.INT]: "int",
  [SettingType.BOOL]: "bool",
  [SettingType.ENUM]: "enum",
  [SettingType.PATH]: "path",
  [SettingType.KEYBINDING]: "keybinding",
  [SettingType.LIST]: "list",
};

export function toSettingFieldView(f: SettingField): SettingFieldView {
  return {
    key: f.key,
    title: f.title || f.key,
    description: f.description,
    group: f.group,
    type: typeMap[f.type],
    enumValues: [...f.enumValues],
    enumLabels: f.enumLabels.length === f.enumValues.length ? [...f.enumLabels] : [],
    enumDescriptions: f.enumDescriptions.length === f.enumValues.length ? [...f.enumDescriptions] : [],
    enumExamples: f.enumExamples.length === f.enumValues.length ? [...f.enumExamples] : [],
    enumReplaced: { ...f.enumReplaced },
    defaultValue: f.defaultValue,
    restartRequired: f.restartRequired,
    min: Number(f.min),
    max: Number(f.max),
    placeholder: f.placeholder,
    page: f.page,
    section: f.section,
    unit: f.unit,
    dependsOn: f.dependsOn,
    dependsOnValue: f.dependsOnValue,
    row: f.row,
  };
}

function toGroupView(g: SettingGroup): SettingGroupView {
  return { id: g.id, title: g.title || g.id, description: g.description };
}

export function toSettingPageView(p: SettingPage): SettingPageView {
  return {
    id: p.id,
    title: p.title || p.id,
    description: p.description,
    sections: p.sections.map((s) => ({ id: s.id, title: s.title, description: s.description })),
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

export async function getSettingsSchema(conn: DaemonConnection = daemon): Promise<SettingsSchemaView> {
  const c = await conn.client(SettingsService);
  const res = await c.getSchema({});
  return { groups: res.groups.map(toGroupView), fields: res.fields.map(toSettingFieldView), pages: res.pages.map(toSettingPageView) };
}

/**
 * Applies a partial change ("" resets a key). Throws SettingsValidationError when the
 * daemon rejects values, other errors as they come.
 */
export async function updateSettings(values: Record<string, string>, conn: DaemonConnection = daemon): Promise<SettingsSnapshotView | null> {
  const c = await conn.client(SettingsService);
  try {
    const res = await c.update({ values });
    return res.settings ? toSettingsSnapshotView(res.settings) : null;
  } catch (err) {
    if (err instanceof ConnectError) {
      const [detail] = err.findDetails(SettingsValidationErrorsSchema);
      if (detail) throw new SettingsValidationError(detail.errors.map((i) => ({ key: i.key, message: i.message })));
    }
    throw err;
  }
}

/** An image in the daemon's backdrops folder (SettingsService.ListBackdrops). */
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
    size: Number(b.size),
    width: b.width,
    height: b.height,
    addedAt: ms(b.addedAt) ?? 0,
  };
}

/** The backdrop images, oldest first. */
export async function listBackdrops(conn: DaemonConnection = daemon): Promise<BackdropView[]> {
  const c = await conn.client(SettingsService);
  return (await c.listBackdrops({})).backdrops.map(toBackdropView);
}

/**
 * Copies the picture at an absolute path into the backdrops folder and selects it
 * (appearance.backdrop = custom). A refusal (not an image, over 24 MiB, gone) is a
 * ConnectError whose rawMessage is for the user.
 */
export async function importBackdrop(path: string, conn: DaemonConnection = daemon): Promise<BackdropView | null> {
  const c = await conn.client(SettingsService);
  const res = await c.importBackdrop({ path });
  return res.backdrop ? toBackdropView(res.backdrop) : null;
}

/** Deletes a backdrop image; the daemon falls back to forest when it was the one shown. */
export async function removeBackdrop(name: string, conn: DaemonConnection = daemon): Promise<void> {
  const c = await conn.client(SettingsService);
  await c.removeBackdrop({ name });
}

/** A backdrop image's bytes, or null when it is gone (or not an image). Other failures throw. */
export async function readBackdrop(name: string, conn: DaemonConnection = daemon): Promise<{ data: Uint8Array; mimeType: string } | null> {
  const c = await conn.client(SettingsService);
  try {
    const res = await c.readBackdrop({ name });
    return { data: res.data, mimeType: res.mimeType };
  } catch (err) {
    if (err instanceof ConnectError && (err.code === Code.NotFound || err.code === Code.InvalidArgument)) return null;
    throw err;
  }
}
