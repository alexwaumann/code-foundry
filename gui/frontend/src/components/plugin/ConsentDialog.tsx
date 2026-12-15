import { Puzzle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { answerConsent, useConsentStore } from "@/stores/pluginConsent";

/** The daemon's question (plugin.ConsentText) as a heading, a version and the rest, word for word. */
function parts(text: string) {
  const match = /^Enable (.+?) (\S+)\? (.+)$/s.exec(text);
  if (!match) return { name: "this plugin", version: "", body: text };
  const [, name = "", version = "", body = ""] = match;
  return { name, version, body };
}

/** The one question before a plugin first runs: what is added, where it comes from, that it can read files, and whether it runs programs. */
export function ConsentDialog() {
  const pending = useConsentStore((s) => s.pending);
  if (!pending) return null;
  const { name, version, body } = parts(pending.text);
  return (
    <Dialog open onOpenChange={open => { if (!open) answerConsent(false); }}>
      <DialogContent data-testid="consent-dialog" className="flex max-h-[80vh] w-[31rem] flex-col overflow-hidden rounded-2xl">
        <div className="min-h-0 overflow-y-auto px-5 pt-5 [overflow-wrap:anywhere]">
          <div className="flex items-center gap-3.5">
            <div className="flex size-12 shrink-0 items-center justify-center rounded-pane border border-cf-info/30 bg-cf-info-surface text-cf-info-text">
              <Puzzle aria-hidden className="size-6" />
            </div>
            <div className="min-w-0">
              <DialogTitle className="text-title" data-testid="consent-title">Enable <bdi>{name}</bdi>?</DialogTitle>
              {version && <p className="mt-1 text-caption">Version {version}</p>}
            </div>
          </div>
          <DialogDescription className="mt-4 whitespace-pre-line text-body-sm">{body}</DialogDescription>
          {pending.caller && <p className="mt-2 text-caption-sm">Asked by <bdi>{pending.caller}</bdi></p>}
        </div>
        <DialogFooter className="shrink-0 px-5 py-4">
          <Button variant="outline" onClick={() => { answerConsent(false); }} data-testid="consent-cancel">Cancel</Button>
          <Button autoFocus onClick={() => { answerConsent(true); }} data-testid="consent-enable">Enable plugin</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
