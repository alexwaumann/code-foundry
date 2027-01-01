import { useRef } from "react";
import { Dialog, DialogBody, DialogButton, DialogButtons, DialogContent, DialogDescription, DialogHeader, DialogNotice, DialogSubtitle, DialogTitle } from "@/components/ui/dialog";
import { useReadableScope } from "@/lib/dialogReadable";
import { cn } from "@/lib/utils";
import { openExternal } from "@/api/app";
import { MarkdownText } from "@/pagelib/MarkdownText";
import type { Tone } from "@/pagelib/operations";
import { answerAlternate, answerButton, answerConfirm, textBlocks, useConfirmStore, type QuestionCloseReason } from "@/stores/confirm";

type Pending = NonNullable<ReturnType<typeof useConfirmStore.getState>["pending"]>;

/** The colour of a notice of each tone: the frame's own for warning and error. */
const noticeColour: Record<Tone, string | undefined> = { info: "text-cf-info-text", success: "text-cf-success-text", warning: undefined, error: undefined };

/** The dialog's content, one per request: a new request starts over with its focus. */
function ConfirmBody({ pending }: { pending: Pending | null }) {
  // A request with no tone ends or deletes something; "success" (a merge) and "neutral" go ahead.
  const destroys = (pending?.tone ?? "warning") === "warning";
  return (
    <>
      <DialogHeader>
        <DialogTitle className="break-words">{pending?.title}</DialogTitle>
        {pending?.subtitle && (
          <DialogSubtitle>
            <span>{pending.subtitle}</span>
          </DialogSubtitle>
        )}
      </DialogHeader>
      {pending?.message && pending.markdown && (
        <DialogBody>
          <DialogDescription asChild>
            {/* No images, no HTML, and a link opens in the browser only on a click. */}
            <div className="cf-markdown max-h-96 overflow-y-auto break-words" data-testid="confirm-markdown">
              <MarkdownText text={pending.message} onLink={(url) => void openExternal(url)} />
            </div>
          </DialogDescription>
        </DialogBody>
      )}
      {pending?.message && !pending.markdown && (
        <DialogBody>
          <DialogDescription asChild>
            <div className="grid max-h-96 gap-3 overflow-y-auto break-words">
              {textBlocks(pending.message).map((b, i) =>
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
          </DialogDescription>
        </DialogBody>
      )}
      {pending?.notice && (
        // The frame's notice has a warning and an error colour so far: info and success take their own.
        <DialogNotice tone={pending.notice.tone === "error" ? "error" : "warning"} data-tone={pending.notice.tone} className={noticeColour[pending.notice.tone]}>
          {pending.notice.text}
        </DialogNotice>
      )}
      <DialogButtons
        start={
          pending?.alternateLabel && (
            <DialogButton destructive onClick={answerAlternate} data-testid="confirm-alternate">
              {pending.alternateLabel}
            </DialogButton>
          )
        }
      >
        <DialogButton
          onClick={() => {
            answerConfirm(false, "cancel");
          }}
          data-testid="confirm-cancel"
        >
          {pending?.cancelLabel ?? "Cancel"}
        </DialogButton>
        {pending?.buttons?.map((b, i, all) => (
          <DialogButton
            key={b.id}
            main={i === all.length - 1}
            destructive={b.destructive === true}
            onClick={() => {
              answerButton(b.id);
            }}
            data-testid="confirm-button"
          >
            {b.label}
          </DialogButton>
        ))}
        {!pending?.buttons && (
          <DialogButton
            main
            // A three-way question's main button is the answer that keeps (Save); its alternate destroys.
            destructive={destroys && !pending?.alternateLabel}
            onClick={() => {
              answerConfirm(true);
            }}
            data-testid="confirm-ok"
          >
            {pending?.confirmLabel ?? "Confirm"}
          </DialogButton>
        )}
      </DialogButtons>
    </>
  );
}

/**
 * Asks before a destructive command runs (Command.requires_confirmation), in the dialog frame: the question
 * for its title (confirmWords), the text under it, Cancel and the button that says what happens, filled at the right. Its tone sets
 * that button's colour: the theme's destructive colour unless the command is a step forward ("success":
 * pr.merge) or the GUI asks about a change that loses nothing ("neutral"), both in the primary colour. A
 * three-way prompt (requestChoice) has its alternate at the left, as a text button in the error colour.
 * No button has the keyboard: ⌘Enter or a click answers, Escape cancels. A guarded request (stores/confirm.ts)
 * takes no answer for a moment (DialogContent `guarded`), and where the theme would make it unreadable
 * it is drawn in the default theme (useReadableScope). Who asked is not named: the title says what is acted on.
 * A plugin's question (requestQuestion) has its own buttons after Cancel, the last the main one, a
 * text in Markdown, and may have a line under its title, a notice above its buttons, and Escape or a
 * click outside that does not close it (Cancel always does); its answer says how the user closed it.
 */
export function ConfirmDialog() {
  const pending = useConfirmStore((s) => s.pending);
  const guarded = pending?.guarded === true;
  const { className: scopeClass, ...scope } = useReadableScope(guarded);
  // How the user is closing it, for a plugin's question: what Radix closes it for, noted just before.
  const how = useRef<QuestionCloseReason>("close");
  const outside = (e: Event) => {
    if (pending?.dismissOnOutsideClick === false) e.preventDefault();
    else how.current = "outside";
  };
  return (
    <Dialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (open) return;
        answerConfirm(false, how.current);
        how.current = "close";
      }}
    >
      <DialogContent
        onEscapeKeyDown={(e) => {
          if (pending?.dismissOnEscape === false) e.preventDefault();
          else how.current = "escape";
        }}
        onPointerDownOutside={outside}
        onInteractOutside={outside}
        width={448}
        guarded={guarded}
        guardKey={pending?.seq}
        className={cn(pending?.centered && "top-1/2 -translate-y-1/2", scopeClass)}
        data-tone={pending?.tone}
        data-testid="confirm-dialog"
        {...scope}
      >
        <ConfirmBody key={pending?.seq} pending={pending} />
      </DialogContent>
    </Dialog>
  );
}
