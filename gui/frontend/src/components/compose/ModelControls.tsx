import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronDown, Lock, Pencil, Shield, ShieldCheck, type LucideIcon } from "lucide-react";
import { ClaudeMarkBrand } from "@/components/icons/ClaudeMark";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { RadioGroup, RadioGroupChoice } from "@/components/ui/radio-group";
import { choiceLabel, EFFORT_CHOICES, PERMISSION_CHOICES, type Choice, type ComposePermission } from "@/lib/compose";
import { modelStops, stopWord } from "@/lib/modelStops";
import { cn } from "@/lib/utils";
import { useModelChoices } from "@/stores/settings";

/** Each permission mode's icon, on the pill and before its stop. */
export const PERMISSION_ICONS: Readonly<Record<ComposePermission, LucideIcon>> = {
  supervised: Lock,
  "accept-edits": Pencil,
  auto: ShieldCheck,
};

/** What the pill says for a value a thread has not set ("" in a thread: the daemon's default). */
const DEFAULT_TEXT = "Default";

/** A mode's icon; a plain shield for a thread's unset mode. */
function permissionIcon(permission: string): LucideIcon {
  return (PERMISSION_ICONS as Readonly<Partial<Record<string, LucideIcon>>>)[permission] ?? Shield;
}

/** An icon picked by value (a mode's), drawn as a component. */
function Glyph({ icon: Icon, className }: { icon: LucideIcon; className?: string }) {
  return <Icon aria-hidden className={className} />;
}

/**
 * The pill's face without the control: the Claude mark, the model, the reasoning level
 * (regular weight), and after a thin rule the permission mode's icon and name when there is
 * one. Also the subagent composer's read-only chip.
 */
export function ModelFace({ model, effort, permission }: { model: string; effort: string; permission?: { value: string; text: string } }) {
  return (
    <>
      <ClaudeMarkBrand aria-hidden className="shrink-0" />
      <span className="min-w-0 truncate" data-slot="face-model">
        {model}
      </span>
      {effort && (
        <span className="shrink-0 font-normal" data-slot="face-effort">
          {effort}
        </span>
      )}
      {permission && (
        <>
          <span aria-hidden className="mx-1 h-3 w-px shrink-0 bg-cf-border-strong" />
          <Glyph icon={permissionIcon(permission.value)} className="shrink-0" />
          <span className="shrink-0" data-slot="face-permission" data-value={permission.value || undefined}>
            {permission.text}
          </span>
        </>
      )}
    </>
  );
}

interface Stop {
  value: string;
  label: string;
  icon?: LucideIcon;
  /** The muted word under the stop (models). */
  word?: string;
}

/**
 * One section's segmented track: a radiogroup of equal-width stops in a sunken container,
 * the picked one raised with a hairline ring. Arrow keys move and pick (Radix). The stops
 * shrink and cut their labels rather than wrap, however many there are.
 */
function Track({ label, stops, value, onChange, testId, describedBy }: { label: string; stops: readonly Stop[]; value: string; onChange: (v: string) => void; testId: string; describedBy?: string }) {
  const columns = { gridTemplateColumns: `repeat(${String(Math.max(stops.length, 1))}, minmax(0, 1fr))` };
  const words = stops.some((s) => s.word);
  return (
    <>
      <RadioGroup
        variant="segmented"
        aria-label={label}
        aria-describedby={describedBy}
        value={value}
        onValueChange={onChange}
        loop
        className="grid h-8 w-full gap-0 border border-cf-border bg-cf-surface-sunken"
        style={columns}
        data-testid={testId}
      >
        {stops.map((s) => (
          <RadioGroupChoice
            key={s.value}
            value={s.value}
            aria-description={s.word || undefined}
            className="min-w-0 justify-center gap-1 px-1 text-caption-sm font-medium text-cf-text-muted hover:text-cf-text aria-checked:bg-cf-surface-raised aria-checked:text-cf-text aria-checked:shadow-none aria-checked:ring-1 aria-checked:ring-cf-border-strong dark:aria-checked:border-transparent dark:aria-checked:bg-cf-control-active [&_svg]:size-3"
            data-value={s.value}
          >
            {s.icon && <s.icon aria-hidden className="shrink-0" />}
            <span className="truncate">{s.label}</span>
          </RadioGroupChoice>
        ))}
      </RadioGroup>
      {words && (
        <div aria-hidden className="mt-1.5 grid text-center text-caption-sm text-cf-text-muted" style={columns} data-testid={`${testId}-words`}>
          {stops.map((s) => (
            <span key={s.value} className={cn("truncate px-1", s.value === value && "text-cf-text")} data-on={s.value === value || undefined}>
              {s.word ?? ""}
            </span>
          ))}
        </div>
      )}
    </>
  );
}

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="px-3 pt-2.5 pb-3">
      <div className="mb-2 text-overline text-cf-text-muted">{label}</div>
      {children}
    </div>
  );
}

const Divider = () => <div aria-hidden className="h-px bg-cf-border" />;

/** A track and its stops, by the RadioGroup parts' slots. */
const TRACK = '[data-slot="radio-group"]';
const STOP = '[data-slot="radio-group-choice"]';

/** The checked stop of a track, else its first. */
function stopOf(group: Element): HTMLElement | null {
  return group.querySelector<HTMLElement>(`${STOP}[aria-checked="true"]`) ?? group.querySelector<HTMLElement>(STOP);
}

export interface ModelControlsProps {
  /** The values; "" for one a thread has not set (the pill says Default, no stop is picked). */
  model: string;
  effort: string;
  permission: string;
  onModel: (v: string) => void;
  onEffort: (v: string) => void;
  onPermission: (v: ComposePermission) => void;
  disabled?: boolean;
  /** Where focus goes once it closes: the composer's prompt. */
  focusAfter: () => void;
  "data-testid": string;
}

/**
 * The composer's one pill for the model, the reasoning level and the permission mode, and
 * its popover: three sections, each a segmented track (Model smallest to largest with a word
 * under each stop, Reasoning, Permission mode with the picked mode's hint under it). It
 * stays open after every pick; Escape, Enter or a click outside closes it and the prompt
 * takes the keyboard. The pill is one Tab stop; inside, Tab and Shift+Tab move between the
 * tracks (WebKit's Tab skips buttons) and the arrows move and pick within one.
 */
export function ModelControls({ model, effort, permission, onModel, onEffort, onPermission, disabled, focusAfter, "data-testid": testId }: ModelControlsProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const hintId = useId();
  const choices = useModelChoices();
  const modelText = model ? choiceLabel(choices, model) : DEFAULT_TEXT;
  const effortText = effort ? choiceLabel(EFFORT_CHOICES, effort) : "";
  const permissionText = permission ? choiceLabel(PERMISSION_CHOICES, permission) : DEFAULT_TEXT;
  const models: Stop[] = modelStops(choices).map((c: Choice) => ({ value: c.value, label: c.label, word: stopWord(c) }));
  const efforts: Stop[] = EFFORT_CHOICES.map((c) => ({ value: c.value, label: c.label }));
  const permissions: Stop[] = PERMISSION_CHOICES.map((c) => ({ value: c.value, label: c.label, icon: PERMISSION_ICONS[c.value] }));
  const hint = PERMISSION_CHOICES.find((c) => c.value === permission)?.hint ?? "";

  const close = () => {
    setOpen(false);
    // Now, not after the exit animation: a key typed right after lands in the prompt.
    focusAfter();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (e.key !== "Tab" || e.metaKey || e.ctrlKey || e.altKey) return;
    const groups = Array.from(contentRef.current?.querySelectorAll(TRACK) ?? []);
    if (groups.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    const at = groups.findIndex((g) => g.contains(document.activeElement));
    const next = groups[(at + (e.shiftKey ? -1 : 1) + groups.length) % groups.length];
    if (next) stopOf(next)?.focus();
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          ref={triggerRef}
          type="button"
          variant="ghost"
          size="xs"
          disabled={disabled}
          aria-label={`Model: ${modelText}${effortText ? `, Reasoning: ${effortText}` : ""}, Permission mode: ${permissionText}`}
          data-compose-stop
          data-testid={testId}
          className="min-w-0 shrink text-cf-text-muted hover:text-cf-text aria-expanded:bg-cf-control-hover aria-expanded:text-cf-text"
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setOpen(true);
            }
          }}
        >
          <ModelFace model={modelText} effort={effortText} permission={{ value: permission, text: permissionText }} />
          <ChevronDown aria-hidden className="shrink-0 opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        ref={contentRef}
        align="end"
        collisionPadding={8}
        // 340px, never wider than the room Radix found (a narrow pane).
        className="w-85 max-w-[var(--radix-popover-content-available-width)] p-0"
        data-testid={`${testId}-popover`}
        onKeyDown={onKeyDown}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          const first = contentRef.current?.querySelector(TRACK);
          if (first) stopOf(first)?.focus();
        }}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          // The prompt, unless the click away landed on another control.
          const el = document.activeElement;
          if (!el || el === document.body || el === triggerRef.current || contentRef.current?.contains(el)) focusAfter();
        }}
      >
        <Section label="Model">
          <Track label="Model" stops={models} value={model} onChange={onModel} testId={`${testId}-model`} />
        </Section>
        <Divider />
        <Section label="Reasoning">
          <Track label="Reasoning" stops={efforts} value={effort} onChange={onEffort} testId={`${testId}-effort`} />
        </Section>
        <Divider />
        <Section label="Permission mode">
          <Track
            label="Permission mode"
            stops={permissions}
            value={permission}
            onChange={(v) => {
              onPermission(v as ComposePermission);
            }}
            testId={`${testId}-permission`}
            describedBy={hint ? hintId : undefined}
          />
          <p id={hintId} className="mt-2 min-h-4 text-caption text-cf-text-muted" data-testid={`${testId}-hint`}>
            {hint}
          </p>
        </Section>
      </PopoverContent>
    </Popover>
  );
}
