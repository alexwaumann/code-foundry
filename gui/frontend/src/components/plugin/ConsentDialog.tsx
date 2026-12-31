import type { PluginConsentView } from "@/api/command";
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

/** The one question before a plugin first runs: what is added, where it comes from, that it can read files, and whether it runs programs. */
export function ConsentDialog() {
  const pending = useConsentStore((s) => s.pending);
  if (!pending) return null;
  return (
    <Dialog open onOpenChange={open => { if (!open) answerConsent(false); }}>
      {/* A thread or a page can ask it, timed to land under a press meant for something else. */}
      <DialogContent width={448} guarded={pending.caller !== undefined} guardKey={pending} data-testid="consent-dialog"
        className="max-h-[80vh] overflow-y-auto [overflow-wrap:anywhere]">
        {pending.consent ? <Parts consent={pending.consent} /> : <Whole text={pending.text} />}
        <DialogButtons>
          <DialogButton onClick={() => { answerConsent(false); }} data-testid="consent-cancel">Cancel</DialogButton>
          <DialogButton main onClick={() => { answerConsent(true); }} data-testid="consent-enable">Enable</DialogButton>
        </DialogButtons>
      </DialogContent>
    </Dialog>
  );
}

/** The question laid out from the daemon's parts: the plugin's name is its author's text, so it is only ever the title's. */
function Parts({ consent: c }: { consent: PluginConsentView }) {
  return (
    <>
      <DialogHeader>
        <DialogTitle data-testid="consent-title">Enable <bdi>{c.name}</bdi>?</DialogTitle>
        {(c.version || c.source) && (
          <DialogSubtitle data-testid="consent-source">
            {c.version && <span>Version <bdi>{c.version}</bdi></span>}
            {c.source && <span>From <bdi>{c.source}</bdi></span>}
          </DialogSubtitle>
        )}
      </DialogHeader>
      <DialogBody>
        <DialogDescription data-testid="consent-body" className="grid gap-2">
          {c.program.length > 0 ? (
            <span>It can read your files and runs programs as you: <code className="font-mono text-cf-text">{c.program.join(" ")}</code></span>
          ) : (
            <span>It adds pages that can read your files and use Code Foundry for you. It runs no program of its own.</span>
          )}
          {c.skills > 0 && <span>It also teaches your agents {c.skills === 1 ? "1 skill" : `${String(c.skills)} skills`}.</span>}
        </DialogDescription>
      </DialogBody>
      {c.takeover && <DialogNotice data-testid="consent-warning">{c.takeover}</DialogNotice>}
    </>
  );
}

/** A question that came without its parts (the call of a caller that does not say who it is is around it), word for word. */
function Whole({ text }: { text: string }) {
  return (
    <>
      <DialogHeader>
        <DialogTitle data-testid="consent-title">Enable this plugin?</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <DialogDescription data-testid="consent-body" className="whitespace-pre-line">{text}</DialogDescription>
      </DialogBody>
    </>
  );
}
