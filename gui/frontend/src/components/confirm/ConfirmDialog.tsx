import type { ComponentProps } from "react";
import { Dialog, DialogBody, DialogButton, DialogButtons, DialogContent, DialogDescription, DialogHeader, DialogNotice, DialogSubtitle, DialogTitle } from "@/components/ui/dialog";
import { useReadableScope } from "@/lib/dialogReadable";
import { openExternal } from "@/api/app";
import { MarkdownText } from "@/pagelib/MarkdownText";
import { answerButton, closeQuestion, textBlocks, useConfirmStore, type QuestionButton } from "@/stores/confirm";

type Pending = NonNullable<ReturnType<typeof useConfirmStore.getState>["pending"]>;

/** The daemon's plain text: paragraphs, and "- " lines as rows. It takes DialogDescription's props, as its child. */
function PlainText({ text, ...props }: ComponentProps<"div"> & { text: string }) {
  return (
    <div {...props} className="grid max-h-96 gap-3 overflow-y-auto break-words">
      {textBlocks(text).map((b, i) =>
        typeof b === "string" ? (
          <p key={i} className="whitespace-pre-wrap">
            {b}
          </p>
        ) : (
          <ul key={i} className="rounded-lg border border-cf-border text-body-sm text-cf-text" data-testid="confirm-list">
            {b.map((row, j) => (
              <li key={j} className="border-t border-cf-divider px-3 py-2 first:border-t-0">
                {row}
              </li>
            ))}
          </ul>
        ),
      )}
    </div>
  );
}

/** What a button of the question's own takes, beside its label: the row holds DialogButtons alone (design/dialogs.test.ts). */
function optionProps(button: QuestionButton, main: boolean) {
  return {
    main,
    destructive: button.destructive === true,
    onClick: () => {
      answerButton(button.id);
    },
    "data-testid": main ? "confirm-ok" : "confirm-button",
    "data-button": button.id,
  };
}

/** The dialog's content, one per question: a new question starts over with its focus. */
function QuestionBody({ pending }: { pending: Pending | null }) {
  const options = pending?.options;
  const buttons = options?.buttons ?? [];
  const main = buttons.at(-1);
  const others = buttons.slice(0, -1);
  // A destructive button that is not the main one sits at the left, apart: Discard … Cancel, Save.
  const apart = others.filter((b) => b.destructive === true);
  const beside = others.filter((b) => b.destructive !== true);
  return (
    <>
      <DialogHeader>
        <DialogTitle className="break-words">{options?.title}</DialogTitle>
        {options?.subtitle && (
          <DialogSubtitle>
            <span>{options.subtitle}</span>
          </DialogSubtitle>
        )}
      </DialogHeader>
      {options?.text && (
        <DialogBody>
          <DialogDescription asChild>
            {pending?.context.plainText ? (
              <PlainText text={options.text} />
            ) : (
              // No images, no HTML, and a link opens in the browser only on a click.
              <div className="cf-markdown max-h-96 overflow-y-auto break-words" data-testid="confirm-markdown">
                <MarkdownText text={options.text} onLink={(url) => void openExternal(url)} />
              </div>
            )}
          </DialogDescription>
        </DialogBody>
      )}
      {options?.notice && <DialogNotice tone={options.notice.tone}>{options.notice.text}</DialogNotice>}
      <DialogButtons
        start={
          apart.length > 0 &&
          apart.map((b) => (
            <DialogButton key={b.id} {...optionProps(b, false)}>
              {b.label}
            </DialogButton>
          ))
        }
      >
        <DialogButton
          onClick={() => {
            closeQuestion("cancel");
          }}
          data-testid="confirm-cancel"
        >
          {options?.cancelLabel ?? "Cancel"}
        </DialogButton>
        {beside.map((b) => (
          <DialogButton key={b.id} {...optionProps(b, false)}>
            {b.label}
          </DialogButton>
        ))}
        {main && <DialogButton {...optionProps(main, true)}>{main.label}</DialogButton>}
      </DialogButtons>
    </>
  );
}

/**
 * Every simple question of the app (stores/confirm.ts ask), in the dialog frame: its title, a line
 * under it, the text, a notice above the buttons, Cancel and one to three buttons, the last the main
 * one, filled at the right in the theme's primary colour, or its destructive colour when it destroys.
 * A destructive button that is not the main one sits at the left, apart (Discard … Cancel, Save). The
 * text is Markdown without images, whose links open only on a click, unless the context says it is the
 * daemon's plain text. No button has the keyboard: ⌘Enter or a click answers; Escape, a click outside
 * (unless the question turns either off) and Cancel close it, which its answer says. A guarded question
 * takes no answer for a moment (DialogContent `guarded`), and where the theme would make it unreadable
 * it is drawn in the default theme (useReadableScope). Who asked is not named: the title says what is
 * acted on.
 */
export function ConfirmDialog() {
  const pending = useConfirmStore((s) => s.pending);
  const guarded = pending?.context.guarded === true;
  const { className: scopeClass, ...scope } = useReadableScope(guarded);
  const options = pending?.options;
  return (
    <Dialog
      open={pending !== null}
      position={options?.position ?? "upper"}
      dismissOnEscape={options?.dismissOnEscape !== false}
      dismissOnOutsideClick={options?.dismissOnOutsideClick !== false}
      onOpenChange={(open, reason) => {
        if (!open) closeQuestion(reason ?? "close");
      }}
    >
      <DialogContent
        guarded={guarded}
        guardKey={pending?.seq}
        className={scopeClass}
        // Where the default theme stands in, a main button that goes ahead is green (index.css .cf-guarded).
        data-tone={options?.buttons.at(-1)?.destructive ? undefined : "success"}
        data-testid="confirm-dialog"
        {...scope}
      >
        <QuestionBody key={pending?.seq} pending={pending} />
      </DialogContent>
    </Dialog>
  );
}
