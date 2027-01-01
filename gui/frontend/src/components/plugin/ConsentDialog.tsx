import type { PluginConsentView } from "@/api/command";
import {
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
import type { DialogRenderProps } from "@/lib/openDialog";

export interface ConsentProps {
  /** The daemon's consent text (plugin.ConsentText), shown whole when the parts did not come. */
  text: string;
  /** The text in parts, as the daemon sends them beside it. */
  consent?: PluginConsentView;
  /** Who asks, when it is not the user's own click: a thread or a page. */
  caller?: string;
  /** It waited for another consent to close, and shows where the presses on that one land. */
  queued?: boolean;
}

/**
 * The one question before a plugin first runs (PluginConsent, ./openConsent.ts): what is added, where
 * it comes from, that it can read files, and whether it runs programs. Enable answers true. It is the
 * one dialog where the user gives trust: no button has the keyboard, and it is guarded when a caller
 * asks or when it waited for another consent.
 */
export function ConsentDialog({ props, resolve, cancel }: DialogRenderProps<ConsentProps, true>) {
  return (
    // A thread or a page can ask it, timed to land under a press meant for something else; one that
    // waited comes up under the presses meant for the consent before it.
    <DialogContent guarded={props.caller !== undefined || props.queued === true} data-testid="consent-dialog" className="[overflow-wrap:anywhere]">
      {props.consent ? <Parts consent={props.consent} /> : <Whole text={props.text} />}
      <DialogButtons>
        <DialogButton onClick={cancel} data-testid="consent-cancel">Cancel</DialogButton>
        <DialogButton main onClick={() => { resolve(true); }} data-testid="consent-enable">Enable</DialogButton>
      </DialogButtons>
    </DialogContent>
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
