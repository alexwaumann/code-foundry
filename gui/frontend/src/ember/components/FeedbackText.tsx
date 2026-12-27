import { useState } from "react";
import type { SelectedLineRange } from "@pierre/diffs";
import { MessageSquarePlus } from "lucide-react";
import type { CompareFileSidesView } from "@/api/compare";
import type { EmberVersionView } from "@/ember/api/emberVersions";
import type { FileRow } from "@/lib/changes";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { versionKey, type OutcomeAnchor } from "@/ember/lib/emberFeedback";
import { TextChanges } from "./ReviewFile";
import type { Feedback } from "./useFeedback";

type Props = { feedback: Feedback; version: EmberVersionView; current: boolean };

const maxQuote = 2000;
const tooLong = "Select up to " + String(maxQuote) + " characters for each comment.";

function selectedText(p: HTMLElement, text: string): OutcomeAnchor | undefined {
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  if (!p.contains(range.commonAncestorContainer)) return;
  const before = range.cloneRange();
  before.selectNodeContents(p);
  before.setEnd(range.startContainer, range.startOffset);
  const start = before.toString().length;
  const quote = range.toString();
  if (quote.trim() && text.slice(start, start + quote.length) === quote) return { kind: "outcome", start, end: start + quote.length, quote };
}

export function Outcome({ version, feedback, current, label }: Props & { label: boolean }) {
  const [selection, setSelection] = useState<OutcomeAnchor>();
  const [keyboard, setKeyboard] = useState(false);
  const { begin: startComment, reveal } = feedback;
  const begin = current && startComment;
  const text = version.outcome;
  const mark = feedback.focused?.source === versionKey(version) ? feedback.focused.anchor : undefined;
  const highlight = mark?.kind === "outcome" && text.slice(mark.start, mark.end) === mark.quote ? mark : undefined;
  function comment() {
    if (!begin) return;
    if (!selection) {
      setKeyboard(!keyboard);
      return;
    }
    begin(selection);
    setKeyboard(false);
    setSelection(undefined);
    window.getSelection()?.removeAllRanges();
  }
  return (
    <div className="space-y-1 text-body-sm wrap-anywhere">
      {label && <p className="text-caption font-medium text-cf-text-muted">v{version.version}</p>}
      {/* WebKit disables caret movement in readOnly textareas. Keep the value
          fixed and allow native keyboard selection, including word movement. */}
      {keyboard && begin ? <Textarea autoFocus aria-readonly="true" aria-label="Select outcome text" value={text} rows={3}
        onBeforeInput={(e) => { e.preventDefault(); }} onChange={(e) => { e.currentTarget.value = text; }}
        onFocus={(e) => { e.currentTarget.setSelectionRange(0, 0); }}
        onSelect={({ currentTarget: el }) => {
          // Textarea selections use LF even when an outcome contains CRLF.
          const raw = (n: number) => {
            let offset = n;
            for (const crlf of text.matchAll(/\r\n/g)) {
              if (crlf.index >= offset) break;
              offset++;
            }
            return offset;
          };
          const start = raw(el.selectionStart);
          const end = raw(el.selectionEnd);
          const quote = text.slice(start, end);
          setSelection(quote.trim() ? { kind: "outcome", start, end, quote } : undefined);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing && selection && selection.quote.length <= maxQuote) {
            e.preventDefault();
            comment();
          }
          if (e.key === "Escape") { e.preventDefault(); setKeyboard(false); setSelection(undefined); }
        }} /> :
        <p className="selectable whitespace-pre-wrap" onMouseUp={(e) => { if (begin) setSelection(selectedText(e.currentTarget, text)); }}>
          {highlight ? <>{text.slice(0, highlight.start)}<mark ref={reveal} className="bg-cf-warning/30 text-inherit">{highlight.quote}</mark>{text.slice(highlight.end)}</> : text || "No outcome was recorded."}
        </p>}
      {begin && text && <div className="flex flex-wrap items-center gap-1">
        <Button type="button" variant="ghost" size="xs" className="-ml-1.5 text-cf-text-muted" disabled={(selection?.quote.length ?? 0) > maxQuote}
          onMouseDown={(e) => { e.preventDefault(); }} onClick={comment}>
          <MessageSquarePlus aria-hidden />{selection ? "Comment on selection" : keyboard ? "Cancel selection" : "Comment on outcome"}
        </Button>
        {keyboard && !selection && <span className="text-caption text-cf-text-muted">Select with Shift + arrows, then press Enter.</span>}
        {selection && selection.quote.length > maxQuote && <span role="alert" className="text-caption text-cf-warning-text">{tooLong}</span>}
      </div>}
      {version.warning && <p className="text-caption text-cf-warning-text">{version.warning}</p>}
    </div>
  );
}

export function FeedbackDiff({ feedback, version, current, previous, sides, file }: Props & {
  previous: EmberVersionView | undefined; sides: CompareFileSidesView; file: FileRow;
}) {
  const [picker, setPicker] = useState(false);
  const [base, setBase] = useState(!sides.new.text);
  const [error, setError] = useState("");
  const { begin: startComment, reveal } = feedback;
  const begin = current && startComment;
  const mark = feedback.focused;
  const a = mark?.anchor;
  const source = mark?.source;
  const old = previous && source === versionKey(previous);
  const range: SelectedLineRange | null = a?.kind === "lines" && a.path === file.path &&
    (a.side === "base" ? !previous && source === versionKey(version) : old || source === versionKey(version))
    ? { start: a.start, end: a.end, side: old || a.side === "base" ? "deletions" : "additions" } : null;
  function select(r: SelectedLineRange | null) {
    if (!begin || !r) return;
    if (r.endSide && r.endSide !== r.side) { setError("Select lines on one side of the diff."); return; }
    const isBase = r.side === "deletions";
    if (previous && isBase) { setError("Earlier versions are read-only. Select lines in the latest version."); return; }
    const start = Math.min(r.start, r.end);
    const end = Math.max(r.start, r.end);
    const lines = (isBase ? sides.old : sides.new).text.split("\n");
    if (!lines.at(-1)) lines.pop();
    if (start < 1 || end > lines.length) { setError("Choose a line range in this file."); return; }
    const quote = lines.slice(start - 1, end).join("\n");
    if (quote.length > maxQuote) { setError(tooLong); return; }
    setPicker(false);
    setError("");
    begin({ kind: "lines", side: isBase ? "base" : "result", path: file.path, start, end, quote });
  }
  return (
    <div ref={range ? reveal : undefined} className="flex min-h-0 min-w-0 flex-1 flex-col gap-1">
      <div className="flex flex-wrap items-center justify-between gap-1 text-caption text-cf-text-muted">
        <span>{previous ? "v" + String(previous.version) : "Saved base"} → v{version.version}</span>
        {begin && <Button type="button" size="xs" variant="ghost" aria-expanded={picker} onClick={() => { setPicker(!picker); setError(""); }}>
          <MessageSquarePlus aria-hidden />Comment on lines
        </Button>}
      </div>
      {begin && picker && <form className="flex flex-wrap items-center gap-1 py-1" onSubmit={(e) => {
        e.preventDefault();
        const value = new FormData(e.currentTarget).get("lines");
        if (typeof value !== "string") return;
        const match = /^(\d+)(?:\s*[-–]\s*(\d+))?$/.exec(value.trim());
        if (!match) { setError("Enter a line number or a range like 3–7."); return; }
        select({ start: Number(match[1]), end: Number(match[2] ?? match[1]), side: base ? "deletions" : "additions" });
      }}>
        {!previous && sides.old.text && sides.new.text && <Button type="button" variant="outline" size="xs" aria-pressed={base}
          onClick={() => { setBase(!base); }}>{base ? "Base" : "Result"}</Button>}
        <Input autoFocus name="lines" className="h-7 min-w-20 flex-1" aria-label="Line numbers" placeholder="e.g. 3–7" />
        <Button type="submit" variant="outline" size="xs">Comment</Button>
      </form>}
      {begin && !picker && <p className="text-caption text-cf-text-muted">Click or drag line numbers to comment.</p>}
      {error && <p role="alert" className="text-caption text-cf-warning-text">{error}</p>}
      <TextChanges sides={sides} file={previous ? { ...file, oldPath: "" } : file} selection={{ range, select: begin ? select : undefined }} />
    </div>
  );
}
