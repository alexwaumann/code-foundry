import type { ReactNode } from "react";
import { ClipboardCopy, Copy, FolderOpen, Pencil, RefreshCw, SquareArrowOutUpRight, WrapText, type IconComponent } from "@cf/icons";
import { RadioGroup, RadioGroupChoice, Tip } from "@cf/ui";
import { CopyButton, IconButton } from "./buttons.js";

interface HeaderProps {
  icon: IconComponent;
  name: string;
  folder: string;
  path: string;
  /** All of the file's text, when it is there to copy. */
  text: string | null;
  /** The name of the look beside Source, and which of the two is on. */
  look: string | undefined;
  source: boolean;
  onSource: (source: boolean) => void;
  wrap: boolean | null;
  onWrap: (wrap: boolean) => void;
  onRefresh: () => void;
  /** Null for a file that the app's editor does not take. */
  onEdit: (() => void) | null;
  onEditor: () => void;
  onFinder: () => void;
  children: ReactNode;
}

export function Header({ icon: Icon, name, folder, path, text, look, source, onSource, wrap, onWrap, onRefresh, onEdit, onEditor, onFinder, children }: HeaderProps) {
  return <header>
    <div className="row">
      <Icon className="file-icon" />
      <Tip label={path} align="start"><span className="path"><strong className="text-body">{name}</strong><span className="text-caption-sm">{folder}</span></span></Tip>
      <CopyButton icon={Copy} label="Copy path" text={path} />
      {text !== null && <CopyButton icon={ClipboardCopy} label="Copy contents" text={text} />}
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
      <span className="details text-caption-sm">{children}</span>
      {wrap !== null && <IconButton icon={WrapText} label="Wrap lines" pressed={wrap} onClick={() => onWrap(!wrap)} />}
    </div>
  </header>;
}
