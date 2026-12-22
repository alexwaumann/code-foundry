import { cancelled, declined, failed } from "@/api/pageFailure";
import { createStore } from "zustand/vanilla";
import { registerOwnDialog, useConfirmStore } from "@/stores/confirm";
import { useLayoutEffect, useState } from "react";
import type { DialogResult, DialogValue, WindowDialog } from "@/pagelib/view";
import { rememberTab, tabState } from "./pageState";

export type DialogDraft = { value: DialogValue; context: string };

export interface WindowRequest {
  spec: WindowDialog;
  initial: DialogValue;
  previous?: string;
  caller: string;
  save: (value: DialogValue) => void;
  finish: (value?: DialogValue, discard?: boolean) => void;
  /** The page or its tab went, so nobody is left to answer. */
  cancel: () => void;
}

function record(input: unknown): input is Record<string, unknown> {
  return !!input && typeof input === "object" && !Array.isArray(input);
}

function label(value: unknown, max: number) {
  return typeof value === "string" && !!value.trim() && value.length <= max && !/[\p{Cc}\p{Cf}]/u.test(value);
}

function key(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9._-]{1,64}$/.test(value);
}

function valid(spec: unknown): spec is WindowDialog {
  if (!record(spec) || (spec.kind !== "confirm" && spec.kind !== "compose") || !label(spec.title, 80) || !label(spec.confirm, 40)) return false;
  if (["subject", "description", "note", "placeholder", "draftContext", "initialContext"].some(k => spec[k] !== undefined && !label(spec[k], 512))) return false;
  if (spec.markdown !== undefined && typeof spec.markdown !== "boolean") return false;
  if (spec.kind !== "compose" && (spec.markdown || spec.draftContext)) return false;
  if (spec.initialContext && !spec.draftContext) return false;
  // What it is among the page's drafts.
  if (spec.id === undefined ? !!spec.draftContext : !key(spec.id)) return false;
  const box = spec.checkbox;
  if (box !== undefined && (!record(box) || !label(box.label, 120) || (box.hint !== undefined && !label(box.hint, 300)) ||
      (box.disabled !== undefined && typeof box.disabled !== "boolean"))) return false;
  const options = spec.choices;
  if (options === undefined) return true;
  if (!Array.isArray(options) || !options.length || options.length > 5) return false;
  const seen = new Set<string>();
  for (const option of options as unknown[]) {
    if (!record(option) || !key(option.id) || seen.has(option.id) || !label(option.label, 40) ||
        (option.confirm !== undefined && !label(option.confirm, 40)) ||
        (option.hint !== undefined && !label(option.hint, 300)) ||
        (option.placeholder !== undefined && !label(option.placeholder, 300)) ||
        (option.tone !== undefined && option.tone !== "success" && option.tone !== "danger" && option.tone !== "neutral") ||
        (option.disabled !== undefined && typeof option.disabled !== "boolean") ||
        (option.optionalText !== undefined && typeof option.optionalText !== "boolean")) return false;
    seen.add(option.id);
  }
  return true;
}

export function parseDialog(args: unknown) {
  if (!record(args) || !valid(args.spec) || !record(args.initial)) return null;
  const { spec, initial } = args;
  const { text = "", checked = false, choice = spec.choices?.find(c => !c.disabled)?.id ?? "" } = initial;
  if (typeof text !== "string" || (spec.kind !== "compose" && text) || Array.from(text).length > 131072 ||
      typeof checked !== "boolean" || (checked && (!spec.checkbox || spec.checkbox.disabled)) ||
      typeof choice !== "string" || (spec.choices ? !spec.choices.some(c => !c.disabled && c.id === choice) : choice !== "")) return null;
  return { spec, initial: { text, checked, choice } };
}

// A dialog owns one window at a time, including while its lazy component loads.
const occupied = createStore<boolean>(() => false);
registerOwnDialog(occupied, open => open);
export function useWindowDialog(tabId: string, identity: string, caller: string, version: number) {
  const [request, show] = useState<WindowRequest | null>(null);
  useLayoutEffect(() => () => request?.cancel(), [request, version, identity]);
  function open(args: unknown, signal: AbortSignal) {
    return new Promise<DialogResult>(resolve => {
      const parsed = parseDialog(args);
      if (!parsed || occupied.getState() || useConfirmStore.getState().pending || signal.aborted || document.querySelector('[role="dialog"], [role="alertdialog"]')) {
        resolve(signal.aborted ? cancelled : !parsed ? failed("invalid", "this dialog is not one that the app can draw: see WindowDialog for what it takes, such as the id that one with a draftContext needs") : failed("unavailable", "another dialog is open"));
        return;
      }
      occupied.setState(true);
      const { spec, initial } = parsed;
      const { id: name = "", draftContext: context } = spec;
      const drafts = tabState(identity)?.dialogs ?? new Map<string, DialogDraft>();
      const draft = context ? drafts.get(name) : undefined;
      const previous = draft?.context ?? spec.initialContext;
      const value = draft ? { ...draft.value } : initial;
      if (!spec.choices?.some(c => !c.disabled && c.id === value.choice)) value.choice = initial.choice;
      if (!spec.checkbox || spec.checkbox.disabled) value.checked = false;
      let finished = false;
      let ended = declined;
      const cancel = () => { ended = cancelled; finish(); };
      function finish(answer?: DialogValue, discard = false) {
        if (finished) return;
        finished = true;
        occupied.setState(false);
        signal.removeEventListener("abort", cancel);
        show(null);
        if (context && (answer || discard)) drafts.delete(name);
        resolve(answer ? { ok: true, data: answer } : {
          ...ended, draftSaved: !!context && drafts.has(name), discarded: discard,
        });
      }
      signal.addEventListener("abort", cancel, { once: true });
      show({
        caller, spec, initial: value, finish, cancel,
        ...(previous && previous !== context && { previous }),
        save(next) {
          if (!context || finished) return;
          drafts.delete(name);
          drafts.set(name, { value: next, context: previous ?? context });
          if (drafts.size > 8) drafts.delete(drafts.keys().next().value ?? "");
          rememberTab(tabId, identity, { dialogs: drafts });
        },
      });
    });
  }
  return { request, open };
}
