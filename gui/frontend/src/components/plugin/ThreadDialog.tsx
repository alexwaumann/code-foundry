import { Send } from "lucide-react";
import { useState } from "react";
import { useArmed } from "@/lib/useArmed";
import { PanelComposer } from "@/components/compose/PanelComposer";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { askedRun, clearPrQuestion, closePrThreadDialog, finishPrThreadDialog, prQuestion, setPrQuestion, usePrThreadDialogStore, type AskedRun, type PrThreadIntent } from "@/stores/prThreadDialog";
import { startPrThread } from "@/stores/prThreads";
import type { PrRef } from "@/surfaces/pullrequestTarget";

/**
 * The dialog's request: what it asks, and how it ends. `accept` runs a choice, which answers the
 * caller and closes the dialog once it succeeds; one that fails leaves it open, and `retry` hears
 * why, so that the user can try again, or copy what they typed.
 */
interface ThreadRequest {
  intent: PrThreadIntent;
  cancel: () => void;
  accept: (run: (r: AskedRun) => Promise<boolean>, retry: (why?: string) => void) => void;
}

/**
 * pr.task's ask: the question, kept as the pull request's unsent one until a thread starts with it.
 * The question goes straight to the new thread; a start that fails leaves the dialog open with the
 * text, and says why when it is known.
 */
function Ask({ request, caller, pr }: { request: ThreadRequest; caller: string; pr: PrRef }) {
  const text = usePrThreadDialogStore(s => prQuestion(s, pr));
  const [busy, lock] = useState(false);
  // Why the last start failed: "" when it is not known, null when it did not fail.
  const [failed, retry] = useState<string | null>(null);
  const armed = useArmed(true);
  const disabled = !armed || !text.trim() || busy;
  function close() {
    if (!busy) request.cancel();
  }
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className="cf-guarded max-w-lg p-5" data-tone="success" onOpenAutoFocus={event => {
      if (!(event.currentTarget instanceof HTMLElement)) return;
      event.preventDefault();
      event.currentTarget.querySelector("textarea")?.focus();
    }}>
      <DialogTitle>Ask a question</DialogTitle>
      <DialogDescription className="mt-2 mb-3 break-words">
        Start a new thread about <strong>{pr.slug + " #" + String(pr.number)}</strong>{caller && <> · Requested by <bdi>{caller}</bdi></>}
      </DialogDescription>
      {failed !== null && <p role="alert" className="mb-2 select-text text-body break-words">{failed ? `Couldn’t start the thread: ${failed}. Your question is still here.` : "Couldn’t start the thread. Your question is still here. Try again."}</p>}
      <PanelComposer ariaLabel="Question" label="Question" text={text} onTextChange={next => { setPrQuestion(pr, next); }}
        placeholder="What would you like to know?" hint="Enter to ask · Shift+Enter for a new line" submitKey="enter"
        submit={{ label: "Ask in new thread", icon: Send, armed, className: "bg-cf-accent text-cf-accent-foreground enabled:hover:bg-cf-accent/90", disabled, busy }}
        onSubmit={() => {
          if (!disabled) {
            lock(true);
            retry(null);
            const sent = text;
            request.accept(async (r) => {
              const started = await startPrThread("ask", pr, sent.trim(), r) !== null;
              if (started) clearPrQuestion(pr, sent);
              return started;
            }, (why) => { lock(false); retry(why ?? ""); });
          }
          // The dialog closes once the thread started (finishPrThreadDialog).
          return Promise.resolve(false);
        }} locked={busy} focusRequest={0} onClose={close}
        testIds={{ root: "page-composer", input: "page-text", hint: "page-hint", cancel: "page-cancel", submit: "page-submit" }} />
    </DialogContent>
  </Dialog>;
}

/** The dialog that a call of pr.task's ask with ask opens (stores/prThreadDialog.ts). */
function ThreadDialog({ request }: { request: ThreadRequest }) {
  return <Ask request={request} caller={request.intent.caller} pr={request.intent.pr} />;
}

/** The app's one such dialog, mounted once (App.tsx). */
export function PrThreadDialog() {
  const intent = usePrThreadDialogStore(s => s.intent);
  const asked = usePrThreadDialogStore(s => s.asked);
  const seq = usePrThreadDialogStore(s => s.seq);
  if (!intent) return null;
  const request: ThreadRequest = {
    intent,
    cancel: closePrThreadDialog,
    accept: (run, retry) => {
      let why: string | undefined;
      void run(askedRun(message => { why = message; })).catch(() => false).then(ok => {
        if (ok) finishPrThreadDialog(asked);
        else retry(why);
      });
    },
  };
  return <ThreadDialog key={seq} request={request} />;
}
