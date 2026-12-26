import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ClipboardCopy, Copy, Folder, Pencil, RefreshCw, SquareArrowOutUpRight, WrapText, type IconComponent } from "@cf/icons";
import { RadioGroup, RadioGroupChoice, Tip } from "@cf/ui";
import { CopyButton, IconButton } from "./buttons.js";
import { fitting, lineCounts, WRAP_MAX_LINE } from "./format.js";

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
  /** The pencil, which turns the editor on and off: null for a file that the editor does not take. It stays on while text typed in it is unsaved. */
  edit: { on: boolean; unsaved: boolean; onClick: () => void } | null;
  /** What the editor says of the text, beside the details: "Unsaved". */
  status: ReactNode;
  /** The editor's Discard and Save, at the end of the second row. */
  actions: ReactNode;
  /** Null: no Open in editor. */
  onEditor: (() => void) | null;
  onFinder: () => void;
  /** The line beside the switch: "6 lines", "397 B", "saved 2m ago". */
  details: readonly string[];
  /** Which of them give way first where there is no room, by index. */
  drop: readonly number[];
}

export function Header({ icon: Icon, name, folder, path, copy, look, source, onSource, controls, below, wrap, longLine, onWrap, onRefresh, edit, status, actions, onEditor, onFinder, details, drop }: HeaderProps) {
  return <header>
    <div className="row">
      <Icon className="file-icon" />
      {/* The folder is cut at its start, so that the part beside the name stays; the marks keep its slashes in place. */}
      <Tip label={path} align="start"><span className="path"><strong className="text-heading">{name}</strong>{folder && <span className="folder text-caption">{`\u200e${folder}\u200e`}</span>}</span></Tip>
      <div className="file-actions">
        {edit && (edit.on && edit.unsaved
          ? <IconButton icon={Pencil} label="Editing: save or discard to stop" pressed disabled onClick={() => {}} />
          : <IconButton icon={Pencil} label="Edit" pressed={edit.on} onClick={edit.onClick} />)}
        <CopyButton icon={Copy} label="Copy path" text={path} />
        {copy && <CopyButton icon={ClipboardCopy} label="Copy contents" text={copy} />}
        {onEditor && <IconButton icon={SquareArrowOutUpRight} label="Open in editor" onClick={onEditor} />}
        <IconButton icon={Folder} label="Open in Finder" onClick={onFinder} />
        <IconButton icon={RefreshCw} label="Refresh" onClick={onRefresh} />
      </div>
    </div>
    <div className="row">
      {look && <RadioGroup variant="segmented" size="sm" aria-label="Show as" value={source ? "source" : "look"} onValueChange={(v) => onSource(v === "source")}>
        <RadioGroupChoice value="look">{look}</RadioGroupChoice>
        <RadioGroupChoice value="source">Source</RadioGroupChoice>
      </RadioGroup>}
      {controls}
      {status}
      <Details parts={details} drop={drop} />
      {wrap !== null && (longLine
        ? <IconButton icon={WrapText} label={`Wrap lines (off here: a line is over ${WRAP_MAX_LINE.toLocaleString("en-US")} characters)`} pressed={false} disabled onClick={() => {}} />
        : <IconButton icon={WrapText} label="Wrap lines" pressed={wrap} onClick={() => onWrap(!wrap)} />)}
      {actions}
    </div>
    {below && <div className="row below">{below}</div>}
  </header>;
}

/** Lines added and taken away, "+3 −1", in the diff's colours. */
function tinted(text: string): ReactNode[] {
  return lineCounts(text).map((piece, i) =>
    i % 2 ? <span key={i} className={piece.startsWith("+") ? "added" : "removed"}>{piece}</span> : piece);
}

/** The parts that fit, in their order, the least useful given up first: never cut in the middle of one but the last. */
function Details({ parts, drop }: { parts: readonly string[]; drop: readonly number[] }) {
  const box = useRef<HTMLSpanElement>(null);
  const ruler = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState<boolean[] | null>(null);
  const key = parts.join("\n");
  useLayoutEffect(() => {
    const el = box.current;
    const measure = ruler.current;
    if (!el || !measure) return;
    const fit = () => {
      const [sep, ...widths] = [...measure.children].map((child) => child.getBoundingClientRect().width);
      const next = fitting(widths, drop, sep ?? 0, el.getBoundingClientRect().width);
      setShown((now) => (now && now.join() === next.join() ? now : next));
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(el);
    return () => watch.disconnect();
  }, [key, drop]);
  const visible = parts.filter((_, i) => shown?.[i] !== false);
  return <span ref={box} className="details text-caption-sm">
    {tinted(visible.join(" \u00b7 "))}
    <span ref={ruler} className="ruler" aria-hidden><span>{" \u00b7 "}</span>{parts.map((part, i) => <span key={i}>{part}</span>)}</span>
  </span>;
}
