import { useCallback, useEffect, useEffectEvent, useMemo, useRef } from "react";
import { FileDiff, FileText, FileX, GitCompare, TriangleAlert } from "lucide-react";
import { getCompareFile, type CompareFileSidesView, type CompareTarget } from "@/api/compare";
import { CodeDiff, CodeScroll, type CodeDiffInput } from "@/components/code/CodeDiff";
import { useCompared } from "@/components/code/useCompared";
import type { SelectedLineRange } from "@pierre/diffs";
import { VIRTUALIZE_LINES } from "@/components/files/CodeBody";
import { LINE_AT, useScrollToLine } from "@/components/files/useScrollToLine";
import type { FilePlace } from "@/components/files/fileActions";
import { FileActions, FileHeader, HeaderAction, WrapToggle } from "@/components/files/FileHeader";
import { firstChangeLine } from "@/components/files/fileKind";
import { useKeepTopLine } from "@/components/files/useKeepTopLine";
import { FileEmptyState, FileLoading, NoticeBar } from "@/components/files/states";
import { useFileChanges, useOnWindowVisible, useTabRead, useThrottled, useWorktreeChanges } from "@/components/files/useTabRead";
import { Button } from "@/components/ui/button";
import { openFileInPanel } from "@/stores/filePanel";
import { useCodeViewStore } from "@/stores/codeView";
import { sourceParam, type DiffMark } from "@/surfaces/diffTarget";
import { compareFileCache } from "./diffCaches";
import { lineShown, modeChange, sameSides, type FileRow } from "./files";
import { useIndexChanges, useStatusChanges } from "./useStatusChanges";

/** The sides' diff, its first change and its length. `comparing`: they have one, and it is not ready. */
function useParsed(d: CompareFileSidesView | null, name: string, oldName: string) {
  const text = d && !d.error && !d.old.binary && !d.new.binary && (d.old.present || d.new.present) ? d : null;
  // A deleted file's new side is empty: every line shows as removed.
  const fileDiff = useCompared(text?.old.present ? { name: oldName, contents: text.old.text } : null, text && { name, contents: text.new.present ? text.new.text : "" });
  const parsed = useMemo(() => (fileDiff ? { fileDiff, first: firstChangeLine(fileDiff), lines: fileDiff.hunks.reduce((n, h) => n + h.unifiedLineCount, 0) } : null), [fileDiff]);
  return { parsed, comparing: text !== null && !parsed };
}

/** Git lists the file as modified, for what is not in its contents: those of the two sides are equal. */
const onlyBeside = (d: CompareFileSidesView, row: FileRow) => !d.status && d.old.present && d.new.present && row.status === "M" && !row.added && !row.deleted;

function Body({ d, error, reload, parsed, comparing, row, listed, compared, mark, seq }: { d: CompareFileSidesView | null; error: string | null; reload: () => void; parsed: ReturnType<typeof useParsed>["parsed"]; comparing: boolean; row: FileRow; listed: boolean; compared: string; mark: DiffMark | undefined; seq: number | undefined }) {
  if (!d && error)
    return (
      <FileEmptyState icon={TriangleAlert} heading="Cannot read the diff" detail={error} testId="diff-error">
        <Button variant="outline" size="sm" onClick={reload} data-testid="file-retry">
          Retry
        </Button>
      </FileEmptyState>
    );
  if (!d || comparing) return <FileLoading />;
  if (d.error) return <FileEmptyState icon={TriangleAlert} heading="Cannot compare" detail={d.error} testId="diff-unavailable" />;
  if (d.old.binary || d.new.binary) return <FileEmptyState icon={FileX} heading="Binary file" detail={d.status === "A" ? "Added" : d.status === "D" ? "Deleted" : "Changed"} testId="diff-binary" />;
  if (d.status === "R" && parsed?.lines === 0) return <FileEmptyState icon={GitCompare} heading="Renamed" detail={`From ${row.oldPath}; the contents are the same.`} testId="diff-renamed" />;
  if ((!parsed || !d.status || parsed.lines === 0) && !listed) return <FileEmptyState icon={GitCompare} heading="No changes" detail={`${row.path} is no longer in this comparison.`} testId="diff-unlisted" />;
  if (!parsed || !d.status || parsed.lines === 0) return <FileEmptyState icon={GitCompare} heading="No changes in the contents" detail={(!d.status && modeChange(row)) || (onlyBeside(d, row) ? "Something else about the file changed." : `${compared}.`)} testId="diff-none" />;
  return <DiffCode input={parsed} lines={parsed.lines} mark={mark} seq={seq} />;
}

/** A mark as the library's selection: the base's lines are its deletions, the head's its additions. */
function markRange(m: DiffMark): SelectedLineRange {
  const side = m.side === "base" ? "deletions" : "additions";
  return { start: m.line, end: m.endLine ?? m.line, side, endSide: side };
}

/**
 * One file's diff, in its scroller.
 * Past VIRTUALIZE_LINES rows (`lines`) only what shows is laid out. Its top row stays across a
 * change of its width (a zoom, a resize of the pane), as the File tab's top line does
 * (components/files/useKeepTopLine.ts).
 */
export function DiffCode({ input, lines, mark, seq }: { input: CodeDiffInput; lines: number; mark?: DiffMark | undefined; seq?: number | undefined }) {
  const box = useRef<HTMLDivElement>(null);
  const virtual = lines > VIRTUALIZE_LINES;
  useKeepTopLine(box, virtual, "index");
  const { endLine = 0, side = "head" } = mark ?? {};
  // A line that the diff does not show is not marked, and nothing scrolls to it.
  const line = mark && lineShown(input.fileDiff.hunks, mark.line, side) ? mark.line : 0;
  const marked = useMemo(() => (line ? { range: markRange({ line, endLine, side }) } : undefined), [line, endLine, side]);
  // The marked line lands a third down, as a File tab's.
  useScrollToLine(box, line || undefined, virtual, LINE_AT, "[data-selected-line]", seq);
  const selection = input.selection ?? marked;
  const diff = <CodeDiff selection={selection} fileDiff={input.fileDiff} loadDiffFiles={input.loadDiffFiles} />;
  return virtual ? (
    <div ref={box} className="flex min-h-0 flex-1 flex-col" data-testid="diff-code" data-virtual="">
      <CodeScroll className="min-h-0 flex-1 overflow-auto">{diff}</CodeScroll>
    </div>
  ) : (
    <div ref={box} className="min-h-0 flex-1 overflow-auto" data-testid="diff-code">
      {diff}
    </div>
  );
}

/**
 * One file of the comparison: its two sides, read when it is shown and not before
 * (ProjectService.GetWorktreeCompareFile), whole, so the library's hunk separators expand
 * into the rest of the file. Read again like the File tab (useTabRead), when git's status moves
 * (the index, which the detail does not follow), when the list's row for it changes, so the code
 * never says less than the row, and when what a side reads from is written: this file on disk,
 * the index. A save that keeps the counts changes nothing else. Refresh reads the list too. `listed` false: the file left
 * the comparison, and it stays on screen saying so, read like any other in case it comes back.
 * `live` false: nothing moves it but Refresh, for one commit, which does not change. `mark`: the
 * line that the tab was opened at, marked and scrolled to, once more for each `seq`.
 */
export function DiffFile({ target, row, listed, compared, onRefresh, live = true, mark, seq }: { target: CompareTarget; row: FileRow; listed: boolean; compared: string; onRefresh: () => void; live?: boolean; mark?: DiffMark | undefined; seq?: number | undefined }) {
  const { projectId, worktree, base, head } = target;
  const key = [projectId, worktree, sourceParam(base), sourceParam(head), row.path, row.oldPath].join("\u0000");
  // A read that answers what the last one did keeps its answer, so nothing is parsed or drawn
  // again: a lockfile's parse and render block the window for seconds, on every unrelated save.
  const last = useRef<{ key: string; sides: CompareFileSidesView | null }>({ key: "", sides: null });
  // Live comparisons (working tree / staged) render cached sides immediately while revalidating
  // so edits whose line counts stayed unchanged are never missed on file revisit; immutable
  // commit comparisons skip the RPC on a fresh cache hit.
  const read = useTabRead<CompareFileSidesView>(
    key,
    async (signal) => {
      const prev = last.current.key === key ? last.current.sides : (compareFileCache.peek(key)?.data ?? null);
      const next = await getCompareFile(target, row.path, row.oldPath, undefined, signal);
      if (prev && sameSides(prev, next)) {
        last.current = { key, sides: prev };
        return prev;
      }
      last.current = { key, sides: next };
      return next;
    },
    { cache: compareFileCache, mode: live ? "revalidate" : "fresh" },
  );
  const { reload } = read;
  const throttled = useThrottled(reload, undefined, read.loading);
  const later = useCallback(() => {
    if (live) throttled();
  }, [live, throttled]);
  const abs = `${worktree.replace(/\/+$/, "")}/${row.path}`;
  useOnWindowVisible(later);
  useWorktreeChanges(projectId, worktree, later);
  useStatusChanges(projectId, worktree, later);
  useFileChanges(base.kind === "working" || head.kind === "working" ? abs : "", later);
  useIndexChanges(base.kind === "staged" || head.kind === "staged" ? worktree : "", later);
  const stamp = `${row.status}|${String(row.added)}|${String(row.deleted)}`;
  const seen = useRef(stamp);
  const again = useEffectEvent(later);
  useEffect(() => {
    if (seen.current === stamp) return;
    seen.current = stamp;
    again();
  }, [stamp]);

  const d = read.data;
  const { parsed, comparing } = useParsed(d, row.path, row.oldPath || row.path);
  const style = useCodeViewStore((s) => s.diffStyle);
  const place = useMemo<FilePlace>(() => ({ project: projectId, dir: worktree, file: abs }), [projectId, worktree, abs]);
  const line = parsed?.first ?? undefined;
  // Where nothing else changed, the body says it.
  const mode = d && !d.error && (d.status || d.old.binary || d.new.binary) && modeChange(row);
  const actions = (
    <>
      {parsed && <WrapToggle />}
      <FileActions
        place={place}
        line={line}
        onRefresh={() => {
          reload();
          onRefresh();
        }}
        extra={
          d?.new.present && !d.new.submodule ? (
            <HeaderAction
              icon={FileText}
              label="Open file"
              testId="diff-open-file"
              onClick={() => {
                openFileInPanel("current", { project: projectId, base: worktree, path: row.path, line });
              }}
            />
          ) : null
        }
      />
    </>
  );
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="diff-file" data-path={row.path} data-style={style} data-loading={read.loading || undefined}>
      <FileHeader icon={FileDiff} name={row.name} dir={row.dir} fullPath={row.oldPath ? `${abs}\nrenamed from ${row.oldPath}` : abs} actions={actions} />
      {d && read.error && <NoticeBar testId="file-refresh-error">Refresh failed: {read.error}</NoticeBar>}
      {mode && <NoticeBar testId="diff-mode">{mode}</NoticeBar>}
      {d && (d.old.truncated || d.new.truncated) && <NoticeBar testId="diff-truncated">Over 1 MiB: the diff covers the first MiB of each side</NoticeBar>}
      {d && !listed && parsed && parsed.lines > 0 && <NoticeBar testId="diff-unlisted-notice">Not in this comparison's file list</NoticeBar>}
      <Body d={d} error={read.error} reload={reload} parsed={parsed} comparing={comparing} row={row} listed={listed} compared={compared} mark={mark} seq={seq} />
    </div>
  );
}
