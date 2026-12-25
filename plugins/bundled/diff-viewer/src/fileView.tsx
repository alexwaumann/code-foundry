import { useRef, useState, type ReactNode } from "react";
import { FileDiff, FileX, GitCompare, TriangleAlert, WrapText } from "@cf/icons";
import { Button, Tip } from "@cf/ui";
import { Diff, type DiffFile, type DiffLocation, type DiffSelection } from "@cf/view";
import { IconButton } from "./buttons.js";
import { Folder } from "./fileList.js";
import { Quote } from "./quote.js";
import { besideContents, firstChange, markOf, modeChange, splitPath } from "./rows.js";
import { Notice, State } from "./states.js";

export interface Look { split: boolean; wrap: boolean; setSplit: (split: boolean) => void; setWrap: (wrap: boolean) => void }

interface FileViewProps {
  /** Undefined once it is no longer among the files. */
  file: DiffFile | undefined;
  path: string;
  /** What hovering the name shows. */
  fullPath: string;
  /** What is compared, for a reader and for what is quoted. */
  compared: string;
  look: Look;
  /** Where there is no file, and where the two sides are the same. */
  gone: string;
  same?: string;
  notice?: string;
  /** A message can be written to the tab's thread. */
  quotes: boolean;
  /** The buttons after Wrap. `line` is where in the new file the reader is. */
  actions: (line: () => number | undefined) => ReactNode;
  /** Where the tab was opened at: its line is marked, and gone to again for each `seq`. */
  at?: Pick<DiffLocation, "path" | "seq" | "line" | "endLine" | "side">;
}

const isSame = ({ patch, base, head }: DiffFile) => (patch === undefined ? base !== undefined && base === head : !/^@@ /m.test(patch));

/** One file: its name, what can be done with it, and its lines. It is drawn anew for another one. */
export function FileView({ file, path, fullPath, compared, look, gone, same, notice, quotes, actions, at }: FileViewProps) {
  const { folder, name } = splitPath(path);
  const [selected, setSelected] = useState<DiffSelection | null>(null);
  // The line that an editor opens at: the one selected, the one the reader scrolled to, else the first that changed.
  const top = useRef<number | undefined>(undefined);
  const line = () => (selected?.side === "head" ? selected.start : undefined) ?? top.current ?? firstChange(file?.base, file?.head);
  const read = file && (file.patch !== undefined || file.base !== undefined);
  const failed = file?.error !== undefined && !read;
  const drawn = file && !file.binary && !failed && !isSame(file);

  const moved = file?.oldPath && file.status !== "modified";
  // Where nothing else changed, the body says it.
  const mode = file && !failed && (file.binary || (read && (drawn || moved))) && modeChange(file);
  const why = file && (besideContents(file) ?? same);
  const marked = markOf(at, path);

  function body() {
    if (!file) return <State icon={GitCompare} title="No changes" detail={gone} />;
    if (file.binary) return <State icon={FileX} title="Binary file" detail={file.status === "added" || file.status === "untracked" ? "Added" : file.status === "deleted" ? "Deleted" : "Changed"} />;
    if (failed) return <State icon={TriangleAlert} title="Cannot read the diff" detail={file.error!}><Button variant="outline" size="sm" onClick={file.load}>Retry</Button></State>;
    if (!drawn) return moved
      ? <State icon={GitCompare} title={file.status === "copied" ? "Copied" : "Renamed"} detail={`From ${file.oldPath}; the contents are the same.`} />
      : <State icon={GitCompare} title="No changes in the contents" {...(why && { detail: why })} />;
    return <Diff className="diff" name={`${compared}: ${path}`} files={[file]} header={false} split={look.split} wrap={look.wrap}
      marked={marked} {...(marked && { reveal: at!.seq })} onTop={(at) => { top.current = at.side === "head" ? at.line : undefined; }} {...(quotes && { onSelect: setSelected })} />;
  }

  return <section className="shown" aria-label={path}>
    <header className="row">
      <FileDiff className="file-icon" />
      <Tip label={fullPath} align="start"><span className="file"><span className="name text-heading">{name}</span>{folder && <Folder path={folder} className="code text-caption" />}</span></Tip>
      <span className="buttons">
        {drawn && read && <IconButton icon={WrapText} label="Wrap lines" pressed={look.wrap} onClick={() => look.setWrap(!look.wrap)} />}
        {actions(line)}
      </span>
    </header>
    {notice && <Notice>{notice}</Notice>}
    {read && file.error !== undefined && <Notice>Refresh failed: {file.error}</Notice>}
    {mode && <Notice>{mode}</Notice>}
    {drawn && file.truncated && <Notice>Over 1 MiB: the diff covers the first MiB of each side</Notice>}
    {body()}
    {drawn && selected && <Quote key={`${selected.side}:${selected.start}:${selected.end}`} selected={selected} compared={compared} />}
  </section>;
}
