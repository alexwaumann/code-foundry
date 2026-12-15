import { useContext } from "react";
import { splitPath } from "@/lib/path";
import { Cut } from "./Cut";
import { noteOf, problemOf, RowsContext, WORDS } from "./fileRow";

function Path({ path, old }: { path: string; old: string | undefined }) {
  const [dir, name] = splitPath(path);
  return (
    <Cut label={old ? `${old} → ${path}` : path} className="flex min-w-0 items-center gap-1.5">
      {old && <><span className="min-w-0 shrink-[2] truncate text-cf-text-muted">{old}</span><span className="shrink-0 text-cf-text-muted">→</span></>}
      <span className="flex min-w-0 items-center">
        {/* Cut at its start: the end tells one folder from another. */}
        {dir && <span className="min-w-0 truncate text-cf-text-muted [direction:rtl]">{`‎${dir}‎`}</span>}
        <span className="max-w-full shrink-0 truncate">{name}</span>
      </span>
    </Cut>
  );
}

export function Retry({ load }: { load: (() => void) | undefined }) {
  return load ? <button type="button" className="shrink-0 rounded-sm px-1 text-caption text-cf-text outline-none hover:bg-cf-control-hover focus-visible:ring-1 focus-visible:ring-cf-focus" onClick={(e) => { e.stopPropagation(); load(); }}>Retry</button> : null;
}

/** One file's row, as in the app's preview of a patch: a click on it folds the file. It stays at the top while the file's lines go by. */
export function DiffFileRow({ id }: { id: string }) {
  const rows = useContext(RowsContext);
  const entry = rows?.entries.get(id);
  if (!rows || !entry) return null;
  const { file, drawn } = entry;
  const note = noteOf(entry);
  const problem = problemOf(entry, rows.unread[id]);
  const folded = rows.folded(entry);
  // One that waits for its contents can be folded, which spares reading them.
  const canFold = note === null || (!drawn && !file.binary && file.error === undefined);
  const toggle = () => { if (canFold) rows.fold(entry); };
  const { added, deleted } = drawn ?? { added: file.added ?? 0, deleted: file.deleted ?? 0 };
  const word = [file.submodule && "submodule", !file.binary && file.status && WORDS[file.status]].filter(Boolean).join(", ");
  const lines = drawn?.rows ?? added + deleted;
  return (
    <div className={`flex h-9 min-w-0 items-center gap-2 border-b border-cf-divider bg-cf-surface px-2 shadow-[0_-1px_0_var(--cf-divider)] text-body-sm ${canFold ? "cursor-pointer" : ""}`} onClick={toggle} data-diff-file={file.path} data-folded={folded}>
      {canFold ? (
        <button type="button" aria-label={`${folded ? "Show" : "Fold"} ${file.path}`} aria-expanded={!folded} className="flex size-5 shrink-0 items-center justify-center rounded-sm text-cf-text-muted outline-none hover:bg-cf-control-hover hover:text-cf-text focus-visible:ring-1 focus-visible:ring-cf-focus" onClick={(e) => { e.stopPropagation(); toggle(); }}>
          {/* lucide's chevrons: the icons' module would split icons.js. */}
          <svg aria-hidden width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={folded ? "m9 18 6-6-6-6" : "m6 9 6 6 6-6"} /></svg>
        </button>
      ) : <span className="size-5 shrink-0" />}
      <span className="flex min-w-0 cf-diff-mono"><Path path={file.path || "(no name)"} old={file.oldPath} /></span>
      {word && <span className={`shrink-0 text-caption-sm ${file.status === "conflicted" ? "text-cf-warning-text" : "text-cf-text-muted"}`}>{word}</span>}
      {problem && <Cut label={problem} className="min-w-0 flex-1 truncate text-caption-sm text-cf-warning-text">{problem}</Cut>}
      <span className="ml-auto flex shrink-0 items-center gap-2 text-caption tabular-nums">
        {note !== null && !(folded && canFold) ? <span>{note}</span> : folded ? <span>{`${lines.toLocaleString()} ${lines === 1 ? "line" : "lines"}`}</span> : null}
        {file.error !== undefined && <Retry load={file.load} />}
        {added > 0 && <span className="cf-diff-mono text-cf-diff-addition">+{added.toLocaleString()}</span>}
        {deleted > 0 && <span className="cf-diff-mono text-cf-diff-deletion">−{deleted.toLocaleString()}</span>}
      </span>
      {rows.actions && <span className="flex shrink-0 items-center" onClick={(e) => { e.stopPropagation(); }}>{rows.actions(file)}</span>}
    </div>
  );
}
