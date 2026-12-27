import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Check, Circle, CircleCheck, Columns2, MessageSquare, Pencil, Send, Trash2 } from "lucide-react";
import type { EmberVersionView } from "@/ember/api/emberVersions";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Tip } from "@/components/ui/tooltip";
import { anchorLabel, feedbackKey, imagePaths, versionKey, type FeedbackComment, type FeedbackDraft } from "@/ember/lib/emberFeedback";
import { cn } from "@/lib/utils";
import { saveFeedback, sendFeedback, setAddressed, useFeedbackStore } from "@/ember/stores/emberFeedback";
import type { Feedback, Mark } from "./useFeedback";

type Version = EmberVersionView | undefined;
type Props = {
  feedback: Feedback;
  saved: Version;
  selected: Version;
  other: Version;
  versions: EmberVersionView[];
  view: (version: EmberVersionView, compare?: EmberVersionView) => void;
};

function Comment({ comment: { anchor, note }, number, children, show, active, actions, id }: {
  comment: FeedbackComment; number: number; id?: string | undefined; children?: ReactNode; actions?: ReactNode; show?: (() => void) | undefined; active?: boolean;
}) {
  const label = anchorLabel(anchor);
  return (
    <li className={cn("flex items-start gap-2 rounded-md px-2 py-1.5 focus-within:bg-cf-control-hover", active && "bg-cf-control-hover")}>
      <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-cf-surface-sunken text-caption font-medium text-cf-text-muted ring-1 ring-cf-border">{number}</span>
      <div className="min-w-0 flex-1">
        {show ? <Tip label={label} whenTruncated><button id={id} type="button" onClick={show}
          className="block max-w-full cursor-pointer truncate rounded-sm text-caption font-medium text-cf-info-text hover:underline focus-visible:ring-2 focus-visible:ring-cf-focus">{label}</button></Tip>
          : <p className="text-caption wrap-anywhere text-cf-text-muted">{label}</p>}
        {anchor.kind !== "image" && <blockquote className="selectable my-1 max-h-20 overflow-y-auto border-l-2 border-cf-border pl-2 text-caption wrap-anywhere whitespace-pre-wrap text-cf-text-muted">{anchor.quote}</blockquote>}
        <p className="selectable text-body-sm wrap-anywhere whitespace-pre-wrap">{note}</p>
        {children}
      </div>
      {actions}
    </li>
  );
}

function Draft({ feedback, draft, show }: { feedback: Feedback; draft: FeedbackDraft; show: (mark: Mark) => void }) {
  const { comments, editor, ...target } = draft;
  const { begin, sending, error, editable } = feedback;
  const images = imagePaths(comments).length;
  const panel = useRef<HTMLDivElement>(null);
  // A narrow pane stacks above chat. Keep the editor and the submit controls
  // in view when a resize changes which part of the preview fits.
  const editing = !!editor;
  useLayoutEffect(() => {
    const element = panel.current;
    const preview = element?.closest("aside");
    if (!element || !preview) return;
    const reveal = () => { element.scrollIntoView({ block: "nearest" }); };
    reveal();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(reveal);
    observer.observe(preview);
    return () => { observer.disconnect(); };
  }, [editing, comments.length]);
  function close(save: boolean) {
    const next = [...comments];
    if (save && editor?.note.trim()) next[editor.index] = { anchor: editor.anchor, note: editor.note.trim() };
    saveFeedback({ ...target, comments: next });
    panel.current?.focus({ preventScroll: true });
  }
  return (
    <div ref={panel} tabIndex={-1} className="space-y-2 rounded-lg border border-cf-border bg-cf-surface-raised p-2 outline-none">
      <div className="flex items-center gap-1.5 px-1 text-label">
        <MessageSquare aria-hidden className="size-3.5" /> Feedback on v{draft.version}
        <span className="ml-auto text-caption text-cf-text-muted">{sending ? "Sending…" : "Draft"}</span>
      </div>
      {editor ? (
        <div className="space-y-2 px-1 pb-1">
          <p className="text-caption wrap-anywhere text-cf-text-muted">{anchorLabel(editor.anchor)}</p>
          {editor.anchor.kind !== "image" && <blockquote className="line-clamp-3 border-l-2 border-cf-info pl-2 text-body-sm wrap-anywhere whitespace-pre-wrap">{editor.anchor.quote}</blockquote>}
          <Textarea autoFocus aria-label="Comment" rows={2} className="max-h-36" placeholder="What should Ember know?" value={editor.note}
            onChange={(e) => { saveFeedback({ ...draft, editor: { ...editor, note: e.target.value } }); }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && editor.note.trim()) { e.preventDefault(); close(true); }
              if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(false); }
            }} />
          <div className="flex justify-end gap-2">
            <Button type="button" size="xs" variant="ghost" onClick={() => { close(false); }}>Cancel</Button>
            <Button type="button" size="xs" disabled={!editor.note.trim()} onClick={() => { close(true); }}>
              <Check aria-hidden />{editor.index === comments.length ? "Add comment" : "Save comment"}
            </Button>
          </div>
        </div>
      ) : <>
        <ol className="max-h-56 overflow-y-auto">
          {comments.map((c, i) => {
            const mark = feedback.marks.get("draft/" + String(i));
            return (
              <Comment key={i} comment={c} id={mark?.id} number={mark?.number ?? i + 1} active={!!mark && mark === feedback.focused} show={mark && (() => { show(mark); })}
                actions={<div className="flex text-cf-text-muted">
                  <Tip label="Edit comment"><Button type="button" size="icon-xs" variant="ghost" aria-label={"Edit comment " + String(mark?.number ?? i + 1)} disabled={!begin}
                    onClick={() => { begin?.(c.anchor, i); }}><Pencil aria-hidden /></Button></Tip>
                  <Tip label="Remove comment"><Button type="button" size="icon-xs" variant="ghost" aria-label={"Remove comment " + String(mark?.number ?? i + 1)} disabled={sending}
                    onClick={() => { saveFeedback({ ...target, comments: comments.filter((_, j) => i !== j) }); }}><Trash2 aria-hidden /></Button></Tip>
                </div>} />
            );
          })}
        </ol>
        {images > 0 && <p className="px-1 text-caption text-cf-text-muted">Includes {images} saved screenshot{images > 1 && "s"}.</p>}
        <div className="flex flex-wrap justify-end gap-1 border-t border-cf-divider pt-2">
          <Button type="button" variant="ghost" size="xs" disabled={!editable} onClick={() => { void sendFeedback(draft, "comment"); }}>Send as feedback only</Button>
          <Button type="button" size="xs" disabled={!editable} onClick={() => { void sendFeedback(draft, "changes"); }}><Send aria-hidden />Request changes</Button>
        </div>
      </>}
      {!editable && !sending && <p role="status" className="px-1 text-caption text-cf-warning-text">Waiting for the board or a queued review. Your draft is saved.</p>}
      {error && <p role="alert" className="px-1 text-caption wrap-anywhere text-cf-warning-text">{error}</p>}
    </div>
  );
}

function EarlierDraft({ draft }: { draft: FeedbackDraft }) {
  const busy = useFeedbackStore((s) => s.sending[feedbackKey(draft)]);
  return (
    <details className="rounded-md border border-cf-warning/30 p-2 text-caption">
      <summary className="cursor-pointer text-cf-warning-text">{busy ? "Sending" : "Unsent feedback"} on v{draft.version} · result or request changed</summary>
      <p className="mt-1">These notes stay with the original result. Copy any that still apply.</p>
      <ol>{[...draft.comments, ...(draft.editor ? [draft.editor] : [])].map((c, i) => <Comment key={i} number={i + 1} comment={c} />)}</ol>
      <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => {
        const { editor: _editor, ...rest } = draft;
        saveFeedback({ ...rest, comments: [] });
      }}>Discard draft</Button>
    </details>
  );
}

function Tracking({ id, latest }: { id: string; latest: Version }) {
  const done = useFeedbackStore((s) => s.addressed[id]);
  const Icon = done ? CircleCheck : Circle;
  return (
    <div className={cn("mt-1 flex flex-wrap items-center gap-1 text-caption", done ? "text-cf-success-text" : "text-cf-warning-text")}>
      <Icon className="size-3" aria-hidden /><span>{done ? "Addressed in v" + String(done.version) : "Open"}</span>
      {latest && <Button type="button" variant="ghost" size="xs" className="text-cf-text-muted"
        onClick={() => { setAddressed(id, done ? undefined : latest); }}>{done ? "Reopen" : "Mark addressed"}</Button>}
    </div>
  );
}

export function FeedbackPanel({ feedback, saved, selected, other, versions, view }: Props) {
  const { draft, stale, batches, marks } = feedback;
  const current = saved === selected;
  const visible = batches.filter((b) => current || (selected && versionKey(b) === versionKey(selected)) || (other && versionKey(b) === versionKey(other)));
  if (!draft && !stale.length && !visible.length) return null;
  function show(mark: Mark, source: EmberVersionView) {
    if (mark.anchor.kind !== "outcome") feedback.selectPath(mark.anchor.path);
    if (mark.anchor.kind === "lines" && mark.anchor.side === "base") view(source);
    else if (saved && saved.version > source.version && current) view(saved, source);
    else if (selected !== source && other !== source) view(source);
    feedback.highlight(mark);
  }
  return (
    <section aria-label="Feedback" data-ember-feedback="" className="shrink-0 space-y-3 px-4 pb-3">
      {draft && selected && <Draft feedback={feedback} draft={draft} show={(m) => { show(m, selected); }} />}
      {stale.map((d) => <EarlierDraft key={feedbackKey(d)} draft={d} />)}
      {visible.map((b) => {
        const source = versions.find((v) => versionKey(v) === versionKey(b) && v.version === b.version);
        const next = current && saved && saved.version > b.version && saved.updatedAtMs > b.updatedAtMs ? saved : undefined;
        return (
          <div key={b.itemId} className="rounded-lg border border-cf-border p-2">
            <div className="flex flex-wrap items-center justify-between gap-1 px-1 text-label">
              {b.queued ? "Queued" : "Feedback"} on v{b.version}
              {next && source && <Button type="button" size="xs" variant={other === source ? "secondary" : "ghost"} aria-pressed={other === source}
                onClick={() => {
                  const first = b.comments[0]?.anchor;
                  if (first && first.kind !== "outcome") feedback.selectPath(first.path);
                  view(next, other === source ? undefined : source);
                }}>
                <Columns2 aria-hidden />Compare v{b.version} &amp; v{next.version}
              </Button>}
            </div>
            {!source && <p className="p-1 text-caption text-cf-text-muted">Original version unavailable.</p>}
            <ol className="max-h-64 overflow-y-auto">
              {b.comments.map((c, i) => {
                const id = b.itemId + "/" + String(i);
                const mark = marks.get(id);
                return (
                  <Comment key={id} comment={c} id={mark?.id} number={mark?.number ?? i + 1} active={!!mark && mark === feedback.focused}
                    show={source && mark && (() => { show(mark, source); })}>
                    {!b.queued && <Tracking id={feedbackKey(b) + id} latest={next && feedback.editable ? next : undefined} />}
                  </Comment>
                );
              })}
            </ol>
          </div>
        );
      })}
    </section>
  );
}
