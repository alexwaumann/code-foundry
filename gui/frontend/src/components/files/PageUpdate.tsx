import { MessageSquareText, X } from "lucide-react";
import type { PageAccessView } from "@/api/page";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/ui/tooltip";
import { askToUpdatePage, FRAMED, SELF_CONTAINED } from "@/lib/outdatedPage";
import { tildify } from "@/lib/path";
import { putInNewThreadComposer, putInThreadComposer } from "@/stores/composerText";
import { keepPageAsItIs } from "@/stores/pageAnswers";

/**
 * Above a page that was written for an earlier version of the app and has asked it for something
 * (lib/outdatedPage.ts), until the user has it updated or says that it works. Beside the page,
 * never over it. `threadId`: the thread whose composer gets the request, null for a new one's.
 */
export function PageUpdate({ outdated, access, threadId, onAsk }: { outdated: boolean; access: PageAccessView | null | undefined; threadId: string | null; onAsk?: () => void }) {
  if (!outdated || !access?.trusted || access.updateDismissed) return null;
  const ask = () => {
    const text = askToUpdatePage(tildify(access.path), access.artifactSdk ? SELF_CONTAINED : FRAMED);
    onAsk?.();
    if (threadId) putInThreadComposer(threadId, text);
    else putInNewThreadComposer(access.path, text);
  };
  return (
    <div role="status" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-cf-divider bg-cf-surface py-1.5 pr-1.5 pl-3.5" data-testid="page-update">
      <p className="min-w-48 flex-1 text-caption text-cf-text-muted">
        <span className="font-medium text-cf-text">This page needs an update.</span>{" "}
        It was made for an earlier Code Foundry, so it may show wrong data, and its actions are off.
      </p>
      <div className="ml-auto flex items-center gap-1">
        <Button type="button" variant="outline" size="xs" onClick={ask}>
          <MessageSquareText aria-hidden />
          Ask Claude
        </Button>
        <Tip label="Dismiss and turn its actions on">
          <Button type="button" variant="ghost" size="icon-xs" className="text-cf-text-muted" aria-label="Dismiss and turn its actions on" onClick={() => { void keepPageAsItIs(access.path); }}>
            <X aria-hidden />
          </Button>
        </Tip>
      </div>
    </div>
  );
}
