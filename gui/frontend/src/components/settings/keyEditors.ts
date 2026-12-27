import type { ComponentType } from "react";
import type { SettingFieldView } from "@/api/settings";
import { viewRoles } from "@/api/viewRoles";
import { BackdropEditor } from "./BackdropEditor";
import { BranchNamingOff } from "./BranchNamingOff";
import { DictationMicrophoneDescription, DictationMicrophoneEditor, DictationNeedsModel, DictationStateChip, DictationToggleEditor } from "./DictationSettings";
import type { SettingEditor } from "./editor";
import { IncludeIgnoredEditor } from "./IncludeIgnoredSettings";
import { PluginViewEditor } from "./PluginViewEditor";
import { SnoozeEventsEditor } from "./SnoozeEventsSettings";
import { ThemeDarkEditor, ThemeLightEditor } from "./ThemeSlotEditor";
import { SmartSwapEditor, SmartSwapForcedNote, ThreadsOpenAsEditor } from "./ThreadsOpenAsSettings";
import { useSmartSwapForced } from "./threadsOpenAsSwitch";
import { VolumeEditor } from "./VolumeEditor";

/**
 * Editors for single settings, by key, ahead of the per-type editor (SettingRow): a
 * setting that needs more than its type's input registers here.
 */
const editors: Partial<Record<string, SettingEditor>> = {
  ...Object.fromEntries(Object.values(viewRoles).map((role) => [role.setting, PluginViewEditor])),
  "notifications.sound_volume": VolumeEditor,
  "appearance.theme_dark": ThemeDarkEditor,
  "appearance.theme_light": ThemeLightEditor,
  "appearance.backdrop": BackdropEditor,
  "dictation.enabled": DictationToggleEditor,
  "dictation.microphone": DictationMicrophoneEditor,
  "layout.threads_open_as": ThreadsOpenAsEditor,
  "layout.smart_swap": SmartSwapEditor,
  // On their page the section draws the list (sectionBodies); these are their search results' editors.
  "files.include_ignored": IncludeIgnoredEditor,
  "threads.snooze_events": SnoozeEventsEditor,
};
export const keyEditors: Readonly<Partial<Record<string, SettingEditor>>> = editors;

/**
 * State beside a setting's title (a chip), by key: a setting whose row also reports
 * something the daemon knows (dictation.enabled: Ready, Unloaded, the engine's failure).
 */
export const keyTitleChips: Readonly<Partial<Record<string, ComponentType>>> = {
  "dictation.enabled": DictationStateChip,
};

/** Words after a setting's description, by key, that depend on state ("Needs the model below."). */
export const keyDescriptionTails: Readonly<Partial<Record<string, ComponentType<{ field: SettingFieldView }>>>> = {
  "dictation.enabled": DictationNeedsModel,
  "projects.branch_naming": BranchNamingOff,
  "layout.smart_swap": SmartSwapForcedNote,
};

/** A description that depends on state, by key, in place of the setting's own (its `fallback`). The search still shows and marks the setting's own. */
export const keyDescriptions: Readonly<Partial<Record<string, ComponentType<{ fallback: string }>>>> = {
  "dictation.microphone": DictationMicrophoneDescription,
};

/**
 * Settings another setting holds at a value for now, by key: a hook that says whether it does.
 * Their row hides the reset arrow while held (the editor shows the held value, disabled), and the
 * stored value is kept for when it is not (layout.smart_swap under Threads open as Panes or Single).
 */
export const keyHeld: Readonly<Partial<Record<string, () => boolean>>> = {
  "layout.smart_swap": useSmartSwapForced,
};

/**
 * Key editors taller than one control (the backdrop's gallery): their row aligns to the
 * top, so the title sits beside the editor's first control and the reset arrow beside it.
 */
const tall = new Set(["appearance.backdrop", "files.include_ignored", "threads.snooze_events"]);
export const tallKeyEditors: ReadonlySet<string> = tall;

/**
 * A mark at the start of a setting's row on its page, by key, given the setting's value: Enable
 * Ember's flame. The row makes room for it; a search result's row has none.
 */
const marks: Partial<Record<string, ComponentType<{ value: string }>>> = {};
export const keyMarks: Readonly<Partial<Record<string, ComponentType<{ value: string }>>>> = marks;

/**
 * Adds the editor of a key that a feature of its own owns (Ember's worker models), when the
 * feature's module loads, so that the settings do not import the feature. `tall`: as
 * tallKeyEditors. A second registration of a key replaces the first (a module loaded again in a test).
 */
export function registerKeyEditor(key: string, editor: SettingEditor, opts: { tall?: boolean } = {}): void {
  editors[key] = editor;
  if (opts.tall) tall.add(key);
}

/** Adds a key's mark (keyMarks), as registerKeyEditor adds an editor. */
export function registerKeyMark(key: string, mark: ComponentType<{ value: string }>): void {
  marks[key] = mark;
}
