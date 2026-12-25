import { StatusCircle } from "@/components/status/StatusCircle";
import { Tip } from "@/components/ui/tooltip";
import { isWorkingThread } from "@/lib/thread";
import { openThread } from "@/stores/openThread";
import { useThreadsStore } from "@/stores/threads";
import { reviewLine, type ReviewRouting } from "@/lib/pr/reviewRouting";

/**
 * A review-request row's line once a thread reviewed the pull request (reviewLine):
 * "Changed since <name> reviewed a3f9c21", "<name> is reviewing a3f9c21" with the app's
 * running mark while that thread works, "<name> reviewed a3f9c21" after. The name opens the
 * thread and truncates first, its full text in a tooltip only when cut. Nothing in state
 * none: the row keeps its own line.
 */
export function ReviewThreadLine({ routing, headSha }: { routing: Pick<ReviewRouting, "state" | "thread">; headSha: string }) {
  // Only a review on this head says it runs: in "Changed since" the thread may be at other work.
  const id = routing.state === "current" ? (routing.thread?.id ?? "") : "";
  const running = useThreadsStore((s) => {
    const t = s.byId[id];
    return t !== undefined && isWorkingThread(t);
  });
  const line = reviewLine(routing, headSha, running);
  const t = routing.thread;
  if (line === null || t === null) return null;
  return (
    // Real spaces around the name (whitespace-pre keeps them in the flex items): copied text and screen readers get words, not "sinceName".
    <span className="flex max-w-full min-w-0 items-center whitespace-nowrap" data-testid="pr-review-thread-line" data-state={routing.state}>
      {line.lead && <span className="shrink-0 whitespace-pre">{`${line.lead} `}</span>}
      {running && <StatusCircle tone="working" className="mr-1 size-3 shrink-0" aria-label="Running" data-testid="pr-review-thread-running" />}
      <Tip label={t.name} whenTruncated>
        <button
          type="button"
          className="min-w-0 truncate rounded-sm text-link outline-none focus-visible:ring-1 focus-visible:ring-cf-focus"
          data-testid="pr-review-thread-link"
          onClick={() => {
            openThread(t.id);
          }}
        >
          {t.name}
        </button>
      </Tip>
      <span className="shrink-0 whitespace-pre">{` ${line.tail}`}</span>
    </span>
  );
}
