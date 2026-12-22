import { useState } from "react";
import type { SettingFieldView } from "@/api/settings";
import { validateSetting } from "@/settings/validate";
import { saveSettings, useSettingsStore, useSettingValue } from "@/stores/settings";
import type { SettingEditor } from "./editor";
import { BoolEditor, EnumEditor, KeybindingEditor, TextEditor } from "./editors";
import { keyEditors } from "./keyEditors";
import { keybindingMessage } from "./model";

const editors: Record<SettingFieldView["type"], SettingEditor> = {
  bool: BoolEditor,
  enum: EnumEditor,
  int: TextEditor,
  string: TextEditor,
  path: TextEditor,
  list: TextEditor,
  keybinding: KeybindingEditor,
};

/** A field's value, its editor, and saving: what every kind of row (full, paired, keybinding) shares. */
export function useSettingField(field: SettingFieldView) {
  const value = useSettingValue(field.key) ?? field.defaultValue;
  const restartPending = useSettingsStore((s) => s.snapshot?.restartPending.includes(field.key) ?? false);
  const fileIssue = useSettingsStore((s) => s.snapshot?.issues.find((i) => i.key === field.key)?.message);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const commit = (raw: string) => {
    const v = validateSetting(field, raw);
    if (!v.ok) {
      setError(v.error);
      return;
    }
    setError(null);
    setPending(true);
    void saveSettings({ [field.key]: v.value }).then((res) => {
      setPending(false);
      // No success toast: the field shows the saved value, and its restart chip a restart it waits for.
      if (!res.ok) setError(res.issues[field.key] ?? res.error);
    });
  };

  const Editor = keyEditors[field.key] ?? editors[field.type];
  const modified = value !== field.defaultValue;
  // A keybinding's refusal names the chord and commands as the page does, not as the file does.
  const issue = error ?? (fileIssue || null);
  const shown = useSettingsStore((s) =>
    issue !== null && field.type === "keybinding" ? keybindingMessage(issue, (id) => s.schema?.fields.find((f) => f.key === `keybindings.${id}`)?.title) : issue,
  );
  const message = error !== null ? shown : shown !== null ? `In the file: ${shown}` : null;
  const editor = <Editor field={field} value={value} pending={pending} invalid={message !== null} commit={commit} setError={setError} />;
  return { value, restartPending, pending, commit, modified, message, editor };
}
