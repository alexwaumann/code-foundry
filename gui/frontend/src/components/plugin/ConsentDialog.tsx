import {
  Dialog,
  DialogBody,
  DialogButton,
  DialogButtons,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogNotice,
  DialogSubtitle,
  DialogTitle,
} from "@/components/ui/dialog";
import { answerConsent, useConsentStore } from "@/stores/pluginConsent";
import { consentParts } from "./consentText";

/** The one question before a plugin first runs: what is added, where it comes from, that it can read files, and whether it runs programs. */
export function ConsentDialog() {
  const pending = useConsentStore((s) => s.pending);
  if (!pending) return null;
  const { name, version, from, runs, body, warnings } = consentParts(pending.text);
  return (
    <Dialog open onOpenChange={open => { if (!open) answerConsent(false); }}>
      {/* A thread or a page can ask it, timed to land under a press meant for something else. */}
      <DialogContent width={448} guarded={pending.caller !== undefined} guardKey={pending} data-testid="consent-dialog"
        className="max-h-[80vh] overflow-y-auto [overflow-wrap:anywhere]">
        <DialogHeader>
          <DialogTitle data-testid="consent-title">Enable <bdi>{name}</bdi>?</DialogTitle>
          {(version || from) && (
            <DialogSubtitle data-testid="consent-source">
              {version && <span>Version {version}</span>}
              {from && <span>From <bdi>{from}</bdi></span>}
            </DialogSubtitle>
          )}
        </DialogHeader>
        <DialogBody>
          <DialogDescription data-testid="consent-body" className="grid gap-2">
            {runs && (
              <span>It can read your files and runs programs as you: <code className="font-mono text-cf-text">{runs}</code></span>
            )}
            {body && <span>{body}</span>}
          </DialogDescription>
        </DialogBody>
        {warnings.map(line => <DialogNotice key={line} data-testid="consent-warning">{line}</DialogNotice>)}
        <DialogButtons>
          <DialogButton onClick={() => { answerConsent(false); }} data-testid="consent-cancel">Cancel</DialogButton>
          <DialogButton main onClick={() => { answerConsent(true); }} data-testid="consent-enable">Enable</DialogButton>
        </DialogButtons>
      </DialogContent>
    </Dialog>
  );
}
