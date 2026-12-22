/**
 * The picker of recent dictations as it reaches the host (gui/picker.go,
 * docs/notes/dictation-recent.md). The host has the words, and sends them by running
 * window.cfPicker in this page alone; nothing here asks for them, and the daemon has none. In a
 * browser there is no host and the calls do nothing: a test runs window.cfPicker itself.
 */
import { Close, Copy, Drawn, Paste, Ready } from "../../bindings/github.com/alexwaumann/code-foundry/gui/pickerservice";
import { inHost } from "./host";

/** What became of a dictation (recentFate in gui/recent.go). */
export type DictationFate = "pasted" | "copied" | "lost";

export interface RecentDictation {
  id: number;
  text: string;
  /** When it ended. */
  atMs: number;
  /** How long it was spoken for. */
  seconds: number;
  /** The app it went to, or was meant for. */
  app: string;
  fate: DictationFate;
}

/** What the host sends: a new `round` each time the picker opens, newest dictation first. */
export interface PickerData {
  round: number;
  /** dictation.paste-last's chord, "" for none. */
  chord: string;
  items: readonly RecentDictation[];
}

declare global {
  interface Window {
    /** The host's way in: the list to show, or null once the picker is hidden. */
    cfPicker?: (data: PickerData | null) => void;
  }
}

function tell(call: () => Promise<unknown>, what: string): void {
  if (!inHost()) return;
  call().catch((err: unknown) => {
    console.warn("picker", what, err);
  });
}

/** Takes what the host sends from now on. */
export function onPickerData(fn: (data: PickerData | null) => void): void {
  window.cfPicker = fn;
  tell(Ready, "ready");
}

/** The list of `round` is drawn: the host may show the panel. */
export function pickerDrawn(round: number): void {
  tell(() => Drawn(round), "drawn");
}

/** Closes the picker and pastes the dictation into the app the user was in. */
export function pasteDictation(id: number): void {
  tell(() => Paste(id), "paste");
}

/** Copies the dictation; false when the clipboard did not take it. */
export async function copyDictation(id: number): Promise<boolean> {
  if (!inHost()) return true;
  return Copy(id);
}

export function closePicker(): void {
  tell(Close, "close");
}
