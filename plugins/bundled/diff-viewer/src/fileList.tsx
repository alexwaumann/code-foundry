import { useCallback, useMemo, type ReactNode } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from "@cf/icons";
import { Input, ListBox } from "@cf/ui";
import type { CompareTotals, DiffFile } from "@cf/view";
import { IconButton } from "./buttons.js";
import { count, filterFiles, filters, fitTop, letters, ROW, splitPath, step } from "./rows.js";

/** A folder that is cut from the left, so that what is next to the name stays. The marks keep its slashes in their places. */
export const Folder = ({ path, className = "" }: { path: string; className?: string }) => <span className={`folder ${className}`}>{`‎${path}‎`}</span>;

export function Counts({ added = 0, deleted = 0, grouped = false }: Pick<DiffFile, "added" | "deleted"> & { grouped?: boolean }) {
  const shown = (n: number) => (grouped ? n.toLocaleString() : n);
  return <>{added > 0 && <span className="added">+{shown(added)}</span>}{deleted > 0 && <span className="deleted">−{shown(deleted)}</span>}</>;
}

function Row({ file }: { file: DiffFile }) {
  const { folder, name } = splitPath(file.path);
  const { letter, tone } = letters[file.status ?? "modified"];
  return <>
    <span className={`letter ${tone}`}>{letter}</span>
    <span className="file"><span className="name">{name}</span>{folder && <Folder path={folder} className="text-caption-sm" />}
      {file.status === "conflicted" && <span className="conflict text-caption-sm">conflict</span>}</span>
    <span className="counts">{file.submodule ? "sub" : file.binary ? "bin" : <Counts {...file} />}</span>
  </>;
}

interface FileListProps {
  files: readonly DiffFile[];
  /** The path of the file that is shown. */
  current: string | undefined;
  onPick: (file: DiffFile) => void;
  /** It has a column of its own. Else it is above the diff, and fitted to the height of the page. */
  beside: boolean;
  height?: number;
  query: string;
  onQuery: (query: string) => void;
  /** What the reader chose for the list above the diff. Null leaves it to the height. */
  folded?: boolean | null;
  onFold?: (folded: boolean) => void;
  /** Left out where something else shows them. */
  totals?: CompareTotals;
  /** What is not in the list, and why. */
  notes?: readonly string[];
  foot?: ReactNode;
  footHeight?: number;
}

/** The changed files, the place among them, and the way to the next. */
export function FileList({ files, current, onPick, beside, height = 0, query, onQuery, folded = null, onFold, totals, notes = [], foot, footHeight = 0 }: FileListProps) {
  const shown = useMemo(() => filterFiles(files, query), [files, query]);
  const paths = useMemo(() => shown.map(({ path }) => path), [shown]);
  const byPath = useMemo(() => new Map(shown.map((file) => [file.path, file])), [shown]);
  const pick = useCallback((path: string) => { const file = byPath.get(path); if (file) onPick(file); }, [byPath, onPick]);
  const at = current === undefined ? -1 : paths.indexOf(current);
  const go = (by: 1 | -1) => { const to = step(shown, current, by); if (to) onPick(to); };
  const filter = query !== "" || filters(files.length, beside);
  const fit = fitTop(height, files.length, filter, footHeight);
  const closed = !beside && (folded ?? fit.folded);
  return <section className={beside ? "files beside" : "files above"} aria-label="Files">
    <div className="totals row text-body-sm">
      {totals && <span>{count(totals.files, "file")} <Counts {...totals} /></span>}
      <span className="place text-caption">{at >= 0 && `${at + 1} of ${shown.length}`}</span>
      <span className="buttons">
        <IconButton icon={ChevronLeft} label="Previous file" onClick={() => go(-1)} />
        <IconButton icon={ChevronRight} label="Next file" onClick={() => go(1)} />
        {!beside && <IconButton icon={closed ? ChevronDown : ChevronUp} label={closed ? "Show files" : "Hide files"} onClick={() => onFold?.(!closed)} />}
      </span>
    </div>
    {!closed && <>
      {filter && <Input className="filter" aria-label="Filter files" placeholder="Filter files" value={query} onChange={(e) => onQuery(e.target.value)} />}
      <div className="list">
        <ListBox label="Changed files" items={paths} current={current} onPick={pick} rowHeight={ROW} maxHeight={beside ? "100%" : fit.rows * ROW}
          tip={(path) => { const from = byPath.get(path)?.oldPath; return from ? { label: `${from} → ${path}` } : { label: path, whenTruncated: true }; }}
          renderItem={(path) => { const file = byPath.get(path); return file && <Row file={file} />; }} />
      </div>
      {query && shown.length === 0 && <p className="none text-caption">No files match</p>}
      {notes.map((note) => <p key={note} className="foot text-caption-sm">{note}</p>)}
    </>}
    {foot}
  </section>;
}
