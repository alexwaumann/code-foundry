import { Check, Send } from "lucide-react";
import { useState } from "react";
import { useArmed } from "@/components/confirm/useArmed";
import { PanelComposer } from "@/components/compose/PanelComposer";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

export interface ComposeRequest {
  caller: string;
  cancel: () => void;
  /** `retry` hears that it failed, and why when it is known, which the dialog says above the text it keeps. */
  insert: (text: string, retry: (why?: string) => void) => void;
  questionFor?: string;
  /** Where the text is kept beyond the dialog (a pull request's unsent question); else the dialog's own. */
  draft?: { text: string; change: (text: string) => void };
}

// All recording, live phrases and corrections stay in the host. The
// document receives only the final text the user explicitly inserts.
// Questions go straight to thread creation and never enter the document.
export default function ComposeDialog({ caller, cancel, insert, questionFor, draft }: ComposeRequest) {
  const [own, setOwn] = useState("");
  const text = draft ? draft.text : own;
  const change = draft ? draft.change : setOwn;
  const [busy, lock] = useState(false);
  // Why the last insert failed: "" when it is not known, null when it did not fail.
  const [failed, retry] = useState<string | null>(null);
  const armed = useArmed(true);
  const disabled = !armed || !text.trim() || busy;
  function close() {
    if (!busy) cancel();
  }
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className="cf-guarded max-w-lg p-5" data-tone="success" onOpenAutoFocus={event => {
      if (!(event.currentTarget instanceof HTMLElement)) return;
      event.preventDefault();
      event.currentTarget.querySelector("textarea")?.focus();
    }}>
      <DialogTitle>{questionFor ? "Ask a question" : "Dictate text"}</DialogTitle>
      <DialogDescription className="mt-2 mb-3 break-words">
        {questionFor ? <>Start a new thread about <strong>{questionFor}</strong>{caller && <> · Requested by <bdi>{caller}</bdi></>}</> :
          <>Only the text you insert will be shared with <bdi>{caller}</bdi>.</>}
      </DialogDescription>
      {failed !== null && <p role="alert" className="mb-2 select-text text-body break-words">{failed ? `Couldn’t start the thread: ${failed}. Your question is still here.` : "Couldn’t start the thread. Your question is still here. Try again."}</p>}
      <PanelComposer ariaLabel={questionFor ? "Question" : "Text to insert"} label={questionFor ? "Question" : "Text to insert"}
        text={text} onTextChange={change} placeholder={questionFor ? "What would you like to know?" : "Start the microphone or type…"}
        hint={questionFor ? "Enter to ask · Shift+Enter for a new line" : "⌘Enter to insert"} submitKey={questionFor ? "enter" : "cmd-enter"}
        submit={{ label: questionFor ? "Ask in new thread" : "Insert", icon: questionFor ? Send : Check,
          armed, className: "bg-cf-accent text-cf-accent-foreground enabled:hover:bg-cf-accent/90", disabled, busy }}
        onSubmit={() => {
          if (!disabled) {
            lock(true);
            retry(null);
            insert(text, (why) => { lock(false); retry(why ?? ""); });
          }
          // The owner closes only after the grant check and dispatch.
          return Promise.resolve(false);
        }} locked={busy} focusRequest={0} onClose={close}
        testIds={{ root: "page-composer", input: "page-text", hint: "page-hint", cancel: "page-cancel", submit: "page-submit" }} />
    </DialogContent>
  </Dialog>;
}
