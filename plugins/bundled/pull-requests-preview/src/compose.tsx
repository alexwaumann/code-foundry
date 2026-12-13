import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Check, MessageSquare, Mic, X } from "@cf/icons";
import { Markdown, phraseAtCaret, useDraft, useView, view, type PullRequestDetail, type PullRequestTarget } from "@cf/view";
import type { useActions } from "./common.js";
import { bodyLimit, bodyStatus, reviewAccess, verdicts, type ReviewDraft, type Verdict } from "./feedback.js";

export type Editor = "comment" | "review" | "reviewers";
export interface EditorProps {
  target: PullRequestTarget;
  detail: PullRequestDetail;
  login: string;
  writable: boolean;
  actions: ReturnType<typeof useActions>;
  close: () => void;
}

export function Modal({ title, children, actions, close, target }: Pick<EditorProps, "actions" | "close" | "target"> & {
  title: string; children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current!;
    const previous = document.activeElement;
    el.showModal();
    el.querySelector<HTMLElement>("[data-focus]")?.focus();
    return () => {
      el.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  return <dialog ref={dialog} className="editor" aria-labelledby="editor-title"
    onCancel={e => { e.preventDefault(); if (!actions.busy) close(); }}
    onKeyDown={e => {
      if (e.key === "Escape" && !e.nativeEvent.isComposing) {
        e.preventDefault();
        if (!actions.busy) close();
      }
    }}>
    <header className="headline">
      <h2 className="text-heading" id="editor-title">{title}</h2>
      <button className="push icon" disabled={!!actions.busy} onClick={close} aria-label="Close"><X /></button>
    </header>
    <p className="muted subject">{target.repo} #{target.number}</p>
    {children}
    <div className="editor-feedback">{actions.message}</div>
  </dialog>;
}

export function Feedback(props: EditorProps & { mode: "review" | "comment" }) {
  const { detail, target, login, actions, mode, close, writable } = props;
  const review = mode === "review";
  const pr = detail.pullRequest!;
  const access = reviewAccess(detail, login);
  const [saved, save] = useDraft<ReviewDraft | null>(mode, null);
  const [initial] = useState<ReviewDraft>(() => saved ?? {
    login, head: pr.headSha, body: "", verdict: review ? access.choose() : "comment",
  });
  const draft = saved ?? initial;
  const verdict = review ? access.choose(draft.verdict) : "comment";
  const field = useRef<HTMLTextAreaElement>(null);
  const canDictate = useView()?.controls?.dictation && !!view.dictate;
  const recording = useRef<AbortController | null>(null);
  const [listening, listen] = useState(false);
  const [failure, fail] = useState("");
  useLayoutEffect(() => () => recording.current?.abort(), []);
  const [preview, setPreview] = useState(false);
  const { body, length, problem } = bodyStatus(draft.body, verdict);
  const changed = review && draft.head !== pr.headSha;
  const unavailable = !writable || (review && !access.review);
  const accountChanged = draft.login.toLowerCase() !== login.toLowerCase();
  const busy = listening || !!actions.busy;
  const disabled = busy || unavailable || changed || accountChanged || !!problem;
  const update = (patch: Partial<ReviewDraft>) => save({ ...draft, verdict, ...patch });
  async function dictate() {
    const el = field.current;
    if (!el || !view.dictate || busy || recording.current) return;
    const { selectionStart: start, selectionEnd: end, value } = el;
    const request = new AbortController();
    recording.current = request;
    listen(true);
    fail("");
    let caret = end;
    try {
      const result = await view.dictate(request.signal);
      if (request.signal.aborted) return;
      if (result.ok && el.value === value) {
        const left = value.slice(0, start), right = value.slice(end);
        const insert = phraseAtCaret(result.data, left.slice(left.lastIndexOf("\n") + 1), right.split("\n", 1)[0]);
        if (insert) {
          update({ body: left + insert + right });
          caret = start + insert.length;
        }
      } else if (!result.ok && result.reason !== "cancelled") fail(result.error);
    } finally {
      recording.current = null;
      if (!request.signal.aborted) {
        listen(false);
        requestAnimationFrame(() => {
          if (el.isConnected) {
            el.focus();
            el.setSelectionRange(caret === end && el.value === value ? start : caret, caret);
          }
        });
      }
    }
  }
  async function submit() {
    if (disabled) return;
    const ok = await actions.run(mode, () => review
      ? view.invoke("pr.review", { ...target, verdict, body })
      : view.invoke("pr.comment", { ...target, body }), review ? verdicts[verdict].done : "Comment posted");
    if (ok) {
      save(null);
      close();
    }
  }
  return <Modal {...props} title={review ? "Review changes" : "Add a comment"}>
    {review && <>
      <div className="verdicts" role="group" aria-label="Review decision">
        {(Object.keys(verdicts) as Verdict[]).map(v =>
          <button key={v} className="control" aria-pressed={v === verdict} disabled={busy || (access.own && v !== "comment")}
            onClick={() => update({ verdict: v })}>{verdicts[v].label}</button>)}
      </div>
      {access.own && <p className="muted hint">You can only comment on your own pull request.</p>}
    </>}
    <div className="headline writing">
      <label className="text-label" htmlFor="feedback-body">Markdown{verdict === "approve" && " (optional)"}</label>
      {!preview && canDictate && <button className="control push" disabled={busy} onClick={() => void dictate()}>
        <Mic />Dictate
      </button>}
      <button className={!preview && canDictate ? "text-link" : "push text-link"} disabled={busy || (!preview && !body)} onClick={() => setPreview(!preview)}>
        {preview ? "Edit" : "Preview"}
      </button>
    </div>
    {preview ? <div className="markdown body-preview"><Markdown text={body} /></div> :
      <textarea ref={field} id="feedback-body" data-focus disabled={busy} rows={7} value={draft.body}
        placeholder={verdict === "request-changes" ? "What should change before merging?" : "Leave a comment…"}
        onChange={e => update({ body: e.target.value })}
        onKeyDown={e => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (!e.repeat) void submit();
          }
        }} />}
    <div className="meta text-caption hint">
      <span className={length > bodyLimit ? "error" : ""}>{problem || "⌘↵ submit · Esc keep draft"}</span>
      <span className="push">{length.toLocaleString()} / {bodyLimit.toLocaleString()}</span>
    </div>
    {failure && <p role="alert" className="alert warning">{failure}</p>}
    {unavailable ? <p className="alert warning">Posting unavailable. Check your access and refresh the pull request.</p> :
      accountChanged || changed ? <div role="alert" className="alert warning">
        {accountChanged ? "GitHub account changed." : "New commits since you started this review."}{" "}
        <button className="text-link" onClick={() => update({ head: pr.headSha, login })}>
          Continue as @{login} on {pr.headSha.slice(0, 7)}
        </button>
      </div> : null}
    <footer className="headline">
      {saved && <button className="text-link" disabled={busy} onClick={() => { save(null); close(); }}>Discard draft</button>}
      <button className="control push" disabled={busy} onClick={close}>Cancel</button>
      <button className="control primary" disabled={disabled} onClick={() => void submit()}>
        {verdict === "approve" ? <Check /> : <MessageSquare />}
        {actions.busy ? "Posting…" : !review ? "Post comment" : verdict === "comment" ? "Submit review" : verdicts[verdict].label}
      </button>
    </footer>
  </Modal>;
}
