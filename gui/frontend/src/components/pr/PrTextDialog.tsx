import type { LucideIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { DictationMic, DictationNote } from "@/components/compose/DictationMic";
import { useComposerDictation } from "@/components/compose/useComposerDictation";
import { useDictatedField } from "@/components/compose/useDictatedField";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { RadioGroup, RadioGroupChoice } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import { Tip } from "@/components/ui/tooltip";
import { LISTENING_PLACEHOLDER } from "@/lib/dictation";
import { composerKeyAction } from "@/lib/pr/keys";
import type { ReviewDialogState } from "@/lib/pr/review";
import { cn } from "@/lib/utils";
import { MarkdownText } from "@/pagelib/MarkdownText";
import { learnCorrections } from "@/stores/dictationLearning";
import { pullRequestKey } from "@/stores/gh";
import type { PrTextDialogOpen } from "@/stores/prTextDialog";
import { PickAnother, PrDialogHeading } from "./PrDialogHeading";

export interface PrTextDialogProps {
  open: PrTextDialogOpen;
  shown: boolean;
  /** useKeyboardReturn's, held by the host so that it outlives an opening. */
  remember: () => void;
  onCloseAutoFocus: (e: Event) => void;
  /** The dialog's test id, and the prefix of its parts' ("pr-review-dialog-input"). */
  testId: string;
  /** More of the dialog's data attributes ("data-verdict"). */
  data?: Record<`data-${string}`, string>;
  badge: ReactNode;
  heading: string;
  prTitle: string;
  /** Pick another, which a dialog that the palette opened has (open.repick). */
  onPickAnother: () => void;
  /** What the dialog asks besides the text, between the heading and the text: a review's verdict. */
  children?: ReactNode;
  text: string;
  setText: (text: string) => void;
  /** The text as the store has it now, which a send reads after dictation has written its last phrase. */
  latestText: () => string;
  /** The text box's name. */
  label: string;
  placeholder: string;
  /** Write and Preview over the text: Preview draws its Markdown as the Pull Request page draws a comment. */
  preview?: boolean;
  state: ReviewDialogState;
  onRetry: () => void;
  /** The refusal that the dialog shows, of its last try; null for none. */
  refusal: string | null;
  /** Cancel, Escape and a click outside: the draft stays. */
  onClose: () => void;
  hint: string;
  /** Whether the confirm may send this text. */
  canSend: (text: string) => boolean;
  /** A send of this pull request's runs. */
  busy: boolean;
  confirm: { label: string; busy: string; icon: LucideIcon; className?: string; ariaLabel: string };
  /** Sends the text; the dialog has stopped dictation and checked canSend and state.sendable. */
  onConfirm: (text: string) => Promise<void>;
}

/**
 * The frame of the app's dialogs that send a text about a pull request (stores/prTextDialog.ts):
 * the review and the comment dialog. The badge, the heading over owner/repo #number and the pull
 * request's title (PrDialogHeading), Pick another at its right when the palette opened it, what
 * the dialog asks besides (`children`), the text box, a line of why it cannot send, a refusal in
 * place, the keys hint, the mic, Try again, Cancel and the confirm. The box has the keyboard and
 * grows with the text; cmd+Enter sends, also from Preview, and Escape cancels (stopping dictation
 * first). The text is the store's draft, so nothing is lost by closing it.
 *
 * With `preview`, Write and Preview: Preview draws the Markdown in the box's place, at least as
 * tall as the box was, with the Pull Request page's renderer and the app's Markdown styles
 * (`cf-markdown`, index.css), without which the window's reset would take the list markers. The box stays where it was, only hidden, so that going back to Write keeps
 * its text, its cursor and its undo history. The mic is not offered meanwhile: what it writes goes
 * in the box.
 */
export function PrTextDialog(p: PrTextDialogProps) {
  const { open, testId, text, state } = p;
  const field = useRef<HTMLTextAreaElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const sending = useRef(false);
  const key = pullRequestKey(open.pr.slug, open.pr.number);
  const dictated = useDictatedField(field, { draft: `${testId}:${key}`, text, setText: p.setText });
  const dictation = useComposerDictation({ draftKey: testId, rootRef, primary: false, insert: dictated.insert });
  const [mode, setMode] = useState<"write" | "preview">("write");
  const [previewHeight, setPreviewHeight] = useState(0);
  // Dictation writes in the box, which then shows.
  const previewing = p.preview === true && mode === "preview" && !dictation.phase;
  const refocus = useRef(false);
  useLayoutEffect(() => {
    const el = field.current;
    if (el && !previewing) {
      // Grows with the text (border-box) up to its max-height, then scrolls.
      el.style.height = "auto";
      el.style.height = `${String(el.scrollHeight + el.offsetHeight - el.clientHeight)}px`;
    }
  }, [text, previewing]);
  useLayoutEffect(() => {
    // Back to Write: the box has the keyboard again, its cursor where it was.
    if (previewing || !refocus.current) return;
    refocus.current = false;
    field.current?.focus();
  }, [previewing]);

  const ready = state.sendable && !p.busy && p.canSend(text);

  const submit = async () => {
    if (sending.current) return;
    sending.current = true;
    try {
      if (dictation.phase) {
        // Dictating: stop, let the last phrase land, then submit the text it made.
        await dictation.flush();
        await new Promise((r) => setTimeout(r, 0));
      }
      const now = p.latestText();
      if (!state.sendable || !p.canSend(now)) return;
      learnCorrections(dictated.takeCorrections());
      await p.onConfirm(now);
    } finally {
      sending.current = false;
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Enter") return;
    const action = composerKeyAction(
      {
        key: e.key,
        shiftKey: e.shiftKey,
        metaKey: e.metaKey,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        isComposing: e.nativeEvent.isComposing,
        // Deprecated, but the only sign of WebKit's IME-confirming Enter (keys.ts).
        // oxlint-disable-next-line typescript/no-deprecated
        keyCode: e.nativeEvent.keyCode,
      },
      "cmd-enter",
    );
    if (action !== "send") return;
    e.preventDefault();
    e.stopPropagation();
    void submit();
  };

  const Icon = p.confirm.icon;
  const controls = p.children !== undefined || p.preview === true;
  return (
    <Dialog
      open={p.shown}
      onOpenChange={(next) => {
        if (!next) p.onClose();
      }}
    >
      <DialogContent
        ref={rootRef}
        className="max-w-md p-5"
        data-testid={testId}
        {...p.data}
        onOpenAutoFocus={(e) => {
          p.remember();
          e.preventDefault();
          const el = field.current;
          if (!el) return;
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        }}
        onCloseAutoFocus={p.onCloseAutoFocus}
        onEscapeKeyDown={(e) => {
          // Escape confirming an IME's text, or stopping dictation, is only that.
          if (e.isComposing || dictation.onEscape()) e.preventDefault();
        }}
        onKeyDown={onKeyDown}
      >
        <PrDialogHeading
          badge={p.badge}
          heading={p.heading}
          slug={open.pr.slug}
          number={open.pr.number}
          prTitle={p.prTitle}
          testId={testId}
          action={open.repick && <PickAnother onClick={p.onPickAnother} testId={`${testId}-pick`} />}
        />
        {controls && (
          <div className="mt-3 flex flex-col gap-1.5">
            {p.children}
            {p.preview && (
              <RadioGroup
                variant="segmented"
                size="sm"
                aria-label="Write or preview"
                value={previewing ? "preview" : "write"}
                onValueChange={(v) => {
                  if (v === "preview") setPreviewHeight(field.current?.offsetHeight ?? 0);
                  else refocus.current = true;
                  setMode(v === "preview" ? "preview" : "write");
                }}
              >
                <RadioGroupChoice value="write" data-testid={`${testId}-write`}>
                  Write
                </RadioGroupChoice>
                <RadioGroupChoice value="preview" data-testid={`${testId}-preview`}>
                  Preview
                </RadioGroupChoice>
              </RadioGroup>
            )}
          </div>
        )}
        <Textarea
          ref={field}
          rows={4}
          value={text}
          aria-label={p.label}
          aria-describedby={`${testId}-hint`}
          placeholder={dictation.listening ? LISTENING_PLACEHOLDER : p.placeholder}
          className={cn("mt-3 max-h-[calc(10lh+1rem+2px)] min-h-0 resize-none overflow-y-auto text-body-sm", previewing && "hidden")}
          data-testid={`${testId}-input`}
          onChange={(e) => {
            dictated.edit(e.target.value);
          }}
        />
        {previewing && (
          <div
            className="cf-markdown mt-3 max-h-[calc(10lh+1rem+2px)] overflow-y-auto rounded-md border border-cf-input px-2.5 py-2 text-body-sm"
            style={{ minHeight: previewHeight || undefined }}
            data-testid={`${testId}-preview-body`}
          >
            {text.trim() === "" ? <p className="text-caption">Nothing to preview</p> : <MarkdownText text={text} />}
          </div>
        )}
        {state.line && (
          <p className={cn("mt-3 text-caption", state.warn && "text-cf-warning-text")} data-testid={`${testId}-reason`}>
            {state.line}
          </p>
        )}
        {p.refusal !== null && (
          <p className="mt-3 text-caption text-cf-error-text" role="alert" data-testid={`${testId}-error`}>
            {p.refusal}
          </p>
        )}
        <div className="mt-4 flex min-w-0 items-center gap-2">
          <Tip label={p.hint} whenTruncated align="start">
            <span id={`${testId}-hint`} className="min-w-0 truncate text-caption-sm" data-testid={`${testId}-hint`}>
              {p.hint}
            </span>
          </Tip>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {!previewing && <DictationMic dictation={dictation} />}
            {state.offerRetry && (
              <Button variant="ghost" size="sm" onClick={p.onRetry} data-testid={`${testId}-retry`}>
                Try again
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={p.onClose} data-testid={`${testId}-cancel`}>
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={!ready && !(dictation.listening && state.sendable && !p.busy)}
              className={p.confirm.className}
              aria-label={p.confirm.ariaLabel}
              onClick={() => void submit()}
              data-testid={`${testId}-confirm`}
            >
              <Icon aria-hidden />
              {p.busy ? p.confirm.busy : p.confirm.label}
            </Button>
          </div>
        </div>
        <DictationNote dictation={dictation} className="mt-2" />
      </DialogContent>
    </Dialog>
  );
}
