import { useState } from "react";
import { Check, CircleX, Eye, MessageSquare } from "lucide-react";
import { DEFAULT_DARK, DEFAULT_LIGHT, themeById } from "@/themes";
import { useArmed } from "@/components/confirm/useArmed";
import { PanelComposer } from "@/components/compose/PanelComposer";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { RadioGroup, RadioGroupChoice } from "@/components/ui/radio-group";
import { MarkdownText } from "@/pagelib/MarkdownText";
import type { DialogValue } from "@/pagelib/view";
import type { WindowRequest } from "./windowDialog";

const tones = {
  neutral: { icon: Eye, badge: "bg-cf-control-hover text-cf-text-muted", button: "bg-cf-accent text-cf-accent-foreground hover:bg-cf-accent/90" },
  success: { icon: Check, badge: "bg-cf-success-surface text-cf-success-text", button: "bg-cf-success text-cf-success-foreground hover:bg-cf-success/90" },
  danger: { icon: CircleX, badge: "bg-cf-error-surface text-cf-error-text", button: "border border-cf-error/40 bg-cf-error-surface text-cf-error-text hover:bg-cf-error/15" },
};

export default function WindowPrompt({ caller, spec, initial, previous, save, finish, scheme }: WindowRequest & { scheme: string }) {
  // Scope every slot to a built-in palette. A plugin can ask to change
  // the user's theme, so the live theme must not control its own prompt.
  const palette = themeById.get(scheme === "light" ? DEFAULT_LIGHT : DEFAULT_DARK);
  if (!palette || palette.user) throw new Error("Missing built-in dialog theme");
  const [value, change] = useState(initial);
  const [resume, acknowledge] = useState(!previous);
  const [preview, toggle] = useState(false);
  const armed = useArmed(true);
  const option = spec.choices?.find(c => c.id === value.choice);
  const tone = tones[option?.tone ?? "neutral"];
  const label = option?.confirm ?? spec.confirm;
  const compose = spec.kind === "compose";
  const length = Array.from(value.text).length;
  const problem = length > 65536 ? "Remove " + (length - 65536).toLocaleString() + " characters" :
    compose && !value.text.trim() && !option?.optionalText ? "Enter text to submit" : "";
  const disabled = !armed || !resume || !!problem;
  const update = (patch: Partial<DialogValue>) => {
    const next = { ...value, ...patch };
    change(next);
    save(next);
  };
  const close = () => { finish(); };
  const submit = () => { if (!disabled) finish(value); };
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className={palette.scheme + " max-h-[82vh] max-w-md overflow-y-auto p-5 text-cf-text"}
      data-theme-scope="" data-theme={palette.id} style={{ ...palette.slots, colorScheme: palette.scheme }}
      data-tone={option?.tone ?? "neutral"} data-testid="plugin-window-dialog"
      onOpenAutoFocus={event => {
        if (!(event.currentTarget instanceof HTMLElement)) return;
        const field = event.currentTarget.querySelector<HTMLElement>(compose ? "textarea" : "[data-cancel]");
        if (field) {
          event.preventDefault();
          field.focus();
          if (field instanceof HTMLTextAreaElement) field.setSelectionRange(field.value.length, field.value.length);
        }
      }} onEscapeKeyDown={event => { if (event.isComposing) event.preventDefault(); }}>
      <div className="flex min-w-0 items-center gap-3">
        <span className={"flex size-8 shrink-0 items-center justify-center rounded-full " + tone.badge}>
          <tone.icon aria-hidden className="size-4" />
        </span>
        <div className="min-w-0">
          <DialogTitle className="wrap-anywhere">{spec.title}</DialogTitle>
          {spec.subject && <p className="wrap-anywhere text-caption text-cf-text-muted">{spec.subject}</p>}
          <DialogDescription className="wrap-anywhere">{spec.description}</DialogDescription>
        </div>
      </div>
      <p className="mt-2 truncate text-caption-sm text-cf-text-muted">Requested by <bdi>{caller}</bdi></p>
      {spec.choices && <RadioGroup variant="segmented" size="sm" aria-label={spec.title} value={value.choice}
        onValueChange={choice => { update({ choice }); }} className="mt-3 flex-wrap">
        {spec.choices.map(c => <RadioGroupChoice key={c.id} value={c.id} disabled={!!c.disabled}>{c.label}</RadioGroupChoice>)}
      </RadioGroup>}
      {option?.hint && <p className="mt-2 wrap-anywhere text-caption">{option.hint}</p>}
      {spec.note && <p className="mt-2 wrap-anywhere text-caption">{spec.note}</p>}
      {spec.checkbox && <label className="mt-3 flex items-start gap-2 text-body-sm">
        <input className="mt-1" type="checkbox" disabled={spec.checkbox.disabled} checked={value.checked} onChange={e => { update({ checked: e.target.checked }); }} />
        <span className="min-w-0 wrap-anywhere">{spec.checkbox.label}
          {spec.checkbox.hint && <span className="block text-caption text-cf-text-muted">{spec.checkbox.hint}</span>}</span>
      </label>}
      {previous && <label className="mt-3 flex gap-2 text-body-sm">
        <input type="checkbox" checked={resume} onChange={e => { acknowledge(e.target.checked); }} />
        <span className="wrap-anywhere">Continue draft from {previous} on {spec.draftContext}</span>
      </label>}
      {compose ? <>
        <PanelComposer ariaLabel={spec.title} className="mt-3 border-0 p-0" label={spec.title} labelClassName="sr-only"
          text={value.text} onTextChange={text => { update({ text }); }} maxLength={131072} placeholder={option?.placeholder ?? spec.placeholder ?? "Enter text…"}
          hint={problem || (spec.draftContext ? "⌘Enter to submit · Esc keeps draft" : "⌘Enter to submit")} submitKey="cmd-enter"
          submit={{ label, icon: option?.tone ? tone.icon : MessageSquare, armed, className: tone.button, disabled, busy: false }}
          onSubmit={() => { submit(); return Promise.resolve(false); }} locked={false} focusRequest={0} onClose={close}
          testIds={{ root: "plugin-composer", input: "plugin-text", hint: "plugin-hint", cancel: "plugin-cancel", submit: "plugin-submit" }} />
        {(spec.markdown || spec.draftContext) && <div className="mt-2 flex items-center justify-between">
          {spec.markdown && <Button variant="ghost" size="xs" disabled={!length && !preview} aria-expanded={preview} onClick={() => { toggle(!preview); }}>
            {preview ? "Hide preview" : "Preview"}</Button>}
          {spec.draftContext && <Button variant="ghost" size="xs" onClick={() => { finish(undefined, true); }}>Discard draft</Button>}
        </div>}
        {preview && <div className="mt-2 max-h-48 overflow-auto"><MarkdownText text={value.text} /></div>}
      </> : <div className="mt-4 flex flex-wrap justify-end gap-2">
        <Button variant="ghost" size="sm" data-cancel onClick={close}>Cancel</Button>
        <Button size="sm" className={tone.button} disabled={disabled} data-confirm-answer onClick={submit}>{label}</Button>
      </div>}
    </DialogContent>
  </Dialog>;
}
