import type { ComponentType, ReactNode } from "react";
import { ClipboardCopy, RefreshCw, SquareArrowOutUpRight, WrapText, type LucideIcon } from "lucide-react";
import { FinderIcon, type AppIconSlotProps } from "@/components/icons/AppIcon";
import { RadioGroup, RadioGroupChoice } from "@/components/ui/radio-group";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/copy/CopyButton";
import { Tip } from "@/components/ui/tooltip";
import { WRAP_MAX_LINE } from "@/components/code/longLines";
import { cn } from "@/lib/utils";
import { setWrap, useCodeViewStore } from "@/stores/codeView";
import { openInEditor, revealInFinder, type FilePlace } from "./fileActions";

/**
 * The File and Diff tabs' header: row one is the file's icon, name and directory (the full
 * path in a tooltip: the row shows it relative, or cut from the left) with the actions at
 * the right; row two, when given, is the tab's mode switches and meta. The library's own
 * file header stays off. `whenTruncated` when `fullPath` is what the row shows (a pull
 * request's repo-relative path): the tooltip then opens only while the row is cut short.
 */
export function FileHeader({
  icon: Icon,
  name,
  dir,
  fullPath,
  whenTruncated = false,
  actions,
  children,
}: {
  icon: LucideIcon;
  name: string;
  dir: string;
  fullPath: string;
  whenTruncated?: boolean;
  actions: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="flex shrink-0 flex-col gap-1 border-b border-cf-divider px-3 pt-2 pb-1.5" data-testid="file-header">
      <div className="flex h-7 min-w-0 items-center gap-2">
        <Icon className="size-4 shrink-0 text-cf-text-muted" aria-hidden />
        <Tip label={fullPath} whenTruncated={whenTruncated} align="start">
          <span className="flex min-w-0 flex-1 items-baseline gap-2" data-testid="file-header-path">
            <span className="max-w-full shrink-0 truncate text-heading" data-testid="file-header-name">
              {name}
            </span>
            {dir && (
              // Truncates from the left (rtl box; the LRMs keep its slashes in place), so the part next to the name stays.
              <span className="min-w-0 truncate text-left text-caption font-mono [direction:rtl]" data-testid="file-header-dir">{`‎${dir}‎`}</span>
            )}
          </span>
        </Tip>
        <div className="ml-auto flex shrink-0 items-center gap-0.5">{actions}</div>
      </div>
      {children && (
        <div className="flex h-7 min-w-0 items-center gap-2" data-testid="file-header-bar">
          {children}
        </div>
      )}
    </header>
  );
}

/** One icon button of the header's actions; the label is its tooltip and accessible name. */
/** `onPress`: the pointer went down on it, before its click (stores/filePanel.ts pressFile). */
export function HeaderAction({ icon: Icon, label, onClick, onPress, testId, pressed, disabled = false, reason }: { icon: LucideIcon | ComponentType<AppIconSlotProps>; label: string; onClick: () => void; onPress?: () => void; testId?: string; pressed?: boolean; disabled?: boolean; reason?: string }) {
  // Disabled by aria-disabled, not `disabled`: a disabled button takes no pointer events, so
  // its tooltip, which says why (`reason`), would never open.
  return (
    <Tip label={disabled && reason ? `${label} (${reason})` : label}>
      <Button
        variant="ghost"
        size="icon-xs"
        className={cn("text-cf-text-muted hover:text-cf-text", pressed && "bg-cf-control-hover text-cf-text", disabled && "opacity-50 hover:bg-transparent hover:text-cf-text-muted")}
        aria-label={label}
        aria-pressed={pressed}
        aria-disabled={disabled || undefined}
        data-testid={testId}
        onClick={disabled ? undefined : onClick}
        onPointerDown={disabled ? undefined : onPress}
      >
        <Icon aria-hidden />
      </Button>
    </Tip>
  );
}

/** Copy path: copies the absolute path; a check for a moment after (components/copy/CopyButton). */
export function CopyPathAction({ path }: { path: string }) {
  return <CopyButton text={path} label="Copy path" testId="file-copy-path" />;
}

/** Copy contents: copies what `contents` gives when pressed (the text, a draft, a table as tab-separated text); a check for a moment after (components/copy/CopyButton). */
export function CopyContentsAction({ contents }: { contents: () => string }) {
  return <CopyButton text={contents} label="Copy contents" icon={ClipboardCopy} testId="file-copy-contents" />;
}

/** Copy path, Copy contents (given `contents`), Open in editor (unless `editor` is false), Open in Finder and Refresh: row one's actions. */
export function FileActions({ place, line, onRefresh, extra, contents, editor = true }: { place: FilePlace; line?: number; onRefresh: () => void; extra?: ReactNode; contents?: () => string; editor?: boolean }) {
  return (
    <>
      {extra}
      <CopyPathAction path={place.file} />
      {contents && <CopyContentsAction contents={contents} />}
      {editor && (
        <HeaderAction
          icon={SquareArrowOutUpRight}
          label="Open in editor"
          testId="file-open-editor"
          onClick={() => {
            openInEditor(place, line);
          }}
        />
      )}
      <HeaderAction
        icon={FinderIcon}
        label="Open in Finder"
        testId="file-reveal"
        onClick={() => {
          revealInFinder(place);
        }}
      />
      <HeaderAction icon={RefreshCw} label="Refresh" testId="file-refresh" onClick={onRefresh} />
    </>
  );
}

/** The wrap toggle at the end of row two (codeView store `wrap`, for every code view); its pressed state shows on and off. */
export function WrapToggle({ longLine = false }: { longLine?: boolean }) {
  const wrap = useCodeViewStore((s) => s.wrap);
  // On a file with a line too long to wrap (components/code/longLines.ts) it is off and says
  // why; the stored choice stays for the next file.
  return (
    <HeaderAction
      icon={WrapText}
      label="Wrap lines"
      pressed={wrap && !longLine}
      disabled={longLine}
      reason={`off here: a line is over ${WRAP_MAX_LINE.toLocaleString("en-US")} characters`}
      testId="file-wrap"
      onClick={() => {
        setWrap(!wrap);
      }}
    />
  );
}

/** A two-or-more-way switch in row two (a compact segmented radio group). */
export function ModeSwitch<T extends string>({ options, value, onChange, label, testId }: { options: readonly { value: T; label: string }[]; value: T; onChange: (v: T) => void; label: string; testId: string }) {
  return (
    <RadioGroup
      variant="segmented"
      size="sm"
      value={value}
      onValueChange={(v) => {
        onChange(v as T);
      }}
      aria-label={label}
      data-testid={testId}
    >
      {options.map((o) => (
        <RadioGroupChoice key={o.value} value={o.value} data-testid={`${testId}-${o.value}`}>
          {o.label}
        </RadioGroupChoice>
      ))}
    </RadioGroup>
  );
}

/** Row two's muted meta ("120 lines · 4 KB · TypeScript"), truncating first. */
export function HeaderMeta({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <span className="min-w-0 truncate text-caption-sm tabular-nums" data-testid={testId}>
      {children}
    </span>
  );
}
