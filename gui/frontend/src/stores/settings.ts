/**
 * Settings from the daemon's settings file. Snapshots arrive on the shared events stream
 * (source "settings"), including edits made to the file by hand; the schema is fetched
 * on every events-stream (re)connect and again when the settings page opens. It carries
 * the model registry (modelChoices). Appearance settings are applied here, so they take
 * effect in every window as soon as a snapshot lands.
 */
import { create } from "zustand";
import { getSettingsSchema, SettingsValidationError, updateSettings, type SettingsSchemaView, type SettingsSnapshotView } from "@/api/settings";
import { errorMessage } from "@/api/stream";
import type { Choice } from "@/lib/compose";
import { currentModel, FALLBACK_MODEL_CHOICES, modelChoicesFromSchema, modelReplacedFromSchema } from "@/lib/models";
import { settingList, typedList } from "@/lib/settingList";
import { setThemePreference, setThemeSlots } from "@/lib/theme";
import { DEFAULT_TERMINAL_FONT_FAMILY, FONT_FALLBACKS } from "@/terminal/fonts";
import { refreshCommands } from "./commands";
import { nextZoom, useUiStore, ZOOM_DEFAULT } from "./ui";

export const KEYS = {
  theme: "appearance.theme",
  themeDark: "appearance.theme_dark",
  themeLight: "appearance.theme_light",
  fontFamily: "appearance.font_family",
  fontSize: "appearance.font_size",
  zoom: "appearance.zoom",
  density: "appearance.density",
  threadWidth: "appearance.thread_width",
  backdrop: "appearance.backdrop",
  backdropFile: "appearance.backdrop_file",
  scrollback: "appearance.scrollback_lines",
} as const;

const KEYBINDING_PREFIX = "keybindings.";

/** appearance.density as a known value; anything else is the default (comfortable). */
export function densityOf(v: string | undefined): "compact" | "comfortable" {
  return v === "compact" ? "compact" : "comfortable";
}

const THREAD_WIDTHS = ["compact", "comfortable", "full"] as const;
export type ThreadWidth = (typeof THREAD_WIDTHS)[number];

/** appearance.thread_width as a known value; anything else is the default (comfortable). */
export function threadWidthOf(v: string | undefined): ThreadWidth {
  return THREAD_WIDTHS.find((w) => w === v) ?? "comfortable";
}

interface SettingsState {
  /** Null until the first snapshot. */
  snapshot: SettingsSnapshotView | null;
  schema: SettingsSchemaView | null;
  schemaError: string | null;
  /** The daemon's model registry from the schema; null until it loads. */
  modelChoices: readonly Choice[] | null;
  /** The registry's retired models, each with its replacement; empty until the schema loads. */
  modelReplaced: Readonly<Record<string, string>>;
}

export const useSettingsStore = create<SettingsState>()(() => ({ snapshot: null, schema: null, schemaError: null, modelChoices: null, modelReplaced: {} }));

function changed(prev: SettingsSnapshotView | null, next: SettingsSnapshotView, key: string): boolean {
  return !prev || prev.values[key] !== next.values[key];
}

function keybindingsChanged(prev: SettingsSnapshotView, next: SettingsSnapshotView): boolean {
  const keys = new Set([...Object.keys(prev.values), ...Object.keys(next.values)]);
  for (const k of keys) if (k.startsWith(KEYBINDING_PREFIX) && prev.values[k] !== next.values[k]) return true;
  return false;
}

/** Applies a snapshot from the events stream (or a newer one from an Update response). */
export function applySettingsSnapshot(next: SettingsSnapshotView): void {
  const prev = useSettingsStore.getState().snapshot;
  useSettingsStore.setState({ snapshot: next });
  const theme = next.values[KEYS.theme];
  if (theme === "system" || theme === "dark" || theme === "light") setThemePreference(theme);
  // Only the keys the snapshot has: lib/theme resets a slot given undefined.
  const slots: { light?: string; dark?: string } = {};
  if (KEYS.themeLight in next.values) slots.light = next.values[KEYS.themeLight];
  if (KEYS.themeDark in next.values) slots.dark = next.values[KEYS.themeDark];
  setThemeSlots(slots);
  if (changed(prev, next, KEYS.fontSize)) {
    const n = Number(next.values[KEYS.fontSize]);
    if (Number.isFinite(n) && n > 0) useUiStore.getState().setFontSize(n);
  }
  // Only a changed value moves the zoom, and none while the window has a zoom of its own to
  // save (zoomUi): a snapshot that arrives meanwhile, its own last save's included, is older.
  if (zoomSaved === zoomPressed && changed(prev, next, KEYS.zoom)) {
    const n = Number(next.values[KEYS.zoom]);
    if (Number.isFinite(n) && n > 0) useUiStore.getState().setZoom(n);
  }
  document.documentElement.dataset.density = densityOf(next.values[KEYS.density]);
  // thread.css sizes a thread's column and composer from html[data-thread-width].
  document.documentElement.dataset.threadWidth = threadWidthOf(next.values[KEYS.threadWidth]);
  // CommandService.List reports keybinding overrides; the daemon applied them before
  // publishing, so re-list now.
  if (prev && keybindingsChanged(prev, next)) void refreshCommands();
}

export function useSettingValue(key: string): string | undefined {
  return useSettingsStore((s) => s.snapshot?.values[key]);
}

/** CSS font-family for the terminal: the setting plus fallbacks, else the bundled font's stack. */
export function terminalFontFamily(setting: string | undefined): string {
  const fonts = settingList(setting);
  return fonts.length > 0 ? `${typedList(fonts)}, ${FONT_FALLBACKS}` : DEFAULT_TERMINAL_FONT_FAMILY;
}

export function useTerminalFontFamily(): string {
  return terminalFontFamily(useSettingValue(KEYS.fontFamily));
}

/** Terminal scrollback rows (the daemon keeps the same number). */
export function useScrollbackLines(): number {
  const v = Number(useSettingValue(KEYS.scrollback));
  return Number.isFinite(v) && v > 0 ? v : 30_000;
}

/** The models the composer offers and threads are named by: the daemon's registry, else its default model alone until the schema loads. */
export function useModelChoices(): readonly Choice[] {
  return useSettingsStore((s) => s.modelChoices) ?? FALLBACK_MODEL_CHOICES;
}

/** A model picked before (a draft's, a discarded setup's) as it is now: a retired model's replacement once the schema has loaded, else itself. */
export function currentModelNow(model: string): string {
  return currentModel(useSettingsStore.getState().modelReplaced, model);
}

export async function loadSettingsSchema(): Promise<void> {
  try {
    const schema = await getSettingsSchema();
    useSettingsStore.setState((s) => ({
      schema,
      schemaError: null,
      modelChoices: modelChoicesFromSchema(schema.fields) ?? s.modelChoices,
      modelReplaced: modelReplacedFromSchema(schema.fields),
    }));
  } catch (err) {
    useSettingsStore.setState({ schemaError: errorMessage(err) });
  }
}

export type SaveResult = { ok: true } | { ok: false; error: string; issues: Record<string, string> };

/** Saves a partial change; "" resets a key to its default. */
export async function saveSettings(values: Record<string, string>): Promise<SaveResult> {
  try {
    const snap = await updateSettings(values);
    const cur = useSettingsStore.getState().snapshot;
    // The events stream delivers the same snapshot; apply the response only if newer.
    if (snap && (!cur || snap.revision > cur.revision)) applySettingsSnapshot(snap);
    return { ok: true };
  } catch (err) {
    if (err instanceof SettingsValidationError) {
      return { ok: false, error: err.message, issues: Object.fromEntries(err.issues.map((i) => [i.key, i.message])) };
    }
    return { ok: false, error: errorMessage(err), issues: {} };
  }
}

let zoomTimer: ReturnType<typeof setTimeout> | undefined;
/** zoomUi's presses, and the last of them whose zoom the settings file has (or failed to take). */
let zoomPressed = 0;
let zoomSaved = 0;

/**
 * cmd+= / cmd+- / cmd+0: steps the page zoom now (the whole window, terminal included,
 * like a browser or T3 Code) and saves it to the settings file shortly after the last
 * press (one write per burst). Without a settings service the zoom is only kept locally.
 */
export function zoomUi(direction: 1 | -1 | null): void {
  const ui = useUiStore.getState();
  ui.setZoom(direction === null ? ZOOM_DEFAULT : nextZoom(ui.zoom, direction));
  if (!useSettingsStore.getState().snapshot) return;
  const press = ++zoomPressed;
  clearTimeout(zoomTimer);
  zoomTimer = setTimeout(() => {
    const zoom = useUiStore.getState().zoom;
    void saveSettings({ [KEYS.zoom]: zoom === ZOOM_DEFAULT ? "" : String(zoom) }).then(() => {
      zoomSaved = Math.max(zoomSaved, press);
    });
  }, 400);
}
