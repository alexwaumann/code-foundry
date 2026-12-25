import type { ReactNode } from "react";
import { ClipboardCopy, Copy, FolderOpen, Pencil, RefreshCw, SquareArrowOutUpRight, WrapText, type IconComponent } from "@cf/icons";
import { RadioGroup, RadioGroupChoice, Tip } from "@cf/ui";
import { CopyButton, IconButton } from "./buttons.js";
import { WRAP_MAX_LINE } from "./format.js";

interface HeaderProps {
  icon: IconComponent;
  name: string;
  folder: string;
  path: string;
  /** What Copy contents copies, when all of the file is there to copy. */
  copy: (() => string) | null;
  /** The name of the look beside Source, and which of the two is on. */
  look: string | undefined;
  source: boolean;
  onSource: (source: boolean) => void;
  /** The look's own controls beside its switch, such as Unified or Split. */
  controls: ReactNode;
  /** Those that take a row of their own, such as a log's levels. */
  below: ReactNode;
  wrap: boolean | null;
  /** A line is too long to wrap, so the lines are not wrapped here. */
  longLine: boolean;
  onWrap: (wrap: boolean) => void;
  onRefresh: () => void;
  /** Null for a file that the app's editor does not take. */
  onEdit: (() => void) | null;
  onEditor: () => void;
  onFinder: () => void;
  children: ReactNode;
}

export function Header({ icon: Icon, name, folder, path, copy, look, source, onSource, controls, below, wrap, longLine, onWrap, onRefresh, onEdit, onEditor, onFinder, children }: HeaderProps) {
  return <header>
    <div className="row">
      <Icon className="file-icon" />
      <Tip label={path} align="start"><span className="path"><strong className="text-body">{name}</strong><span className="text-caption-sm">{folder}</span></span></Tip>
      <CopyButton icon={Copy} label="Copy path" text={path} />
      {copy && <CopyButton icon={ClipboardCopy} label="Copy contents" text={copy} />}
      {onEdit && <IconButton icon={Pencil} label="Edit" onClick={onEdit} />}
      <IconButton icon={SquareArrowOutUpRight} label="Open in editor" onClick={onEditor} />
      <IconButton icon={FolderOpen} label="Show in Finder" onClick={onFinder} />
      <IconButton icon={RefreshCw} label="Refresh" onClick={onRefresh} />
    </div>
    <div className="row">
      {look && <RadioGroup variant="segmented" size="sm" aria-label="Show as" value={source ? "source" : "look"} onValueChange={(v) => onSource(v === "source")}>
        <RadioGroupChoice value="look">{look}</RadioGroupChoice>
        <RadioGroupChoice value="source">Source</RadioGroupChoice>
      </RadioGroup>}
      {controls}
      <span className="details text-caption-sm">{children}</span>
      {wrap !== null && (longLine
        ? <IconButton icon={WrapText} label={`Wrap lines (off here: a line is over ${WRAP_MAX_LINE.toLocaleString("en-US")} characters)`} pressed={false} disabled onClick={() => {}} />
        : <IconButton icon={WrapText} label="Wrap lines" pressed={wrap} onClick={() => onWrap(!wrap)} />)}
    </div>
    {below && <div className="row">{below}</div>}
  </header>;
}
