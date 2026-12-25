/**
 * pr.get's work for component tests: the daemon's answer, worked out by the mock's port of the rule
 * (mock/prWork.ts) from what the window's stores hold of the threads, the projects and the pull
 * request, and given again on each change of them, as the daemon's watch does. Wire it in with
 * vi.mock, passing the real view model:
 *
 *   vi.mock("@/api/prWork", async (orig) => { const real = await orig<typeof import("@/api/prWork")>(); return { ...real, watchPrWork: (await import("@/test/prWorkFake")).fakeWatchPrWork(real.prWorkOf) }; });
 */
import type { PrWorkView } from "@/api/prWork";
import type { Work } from "@/pagelib/operations";
import { onPullRequestDetails, pullRequestDetail, pullRequestKey } from "@/stores/gh";
import { useProjectsStore } from "@/stores/projects";
import { useThreadsStore } from "@/stores/threads";
import type { PrRef } from "@/surfaces/pullrequestTarget";
import { routeWork, workClones, workThreads } from "../../mock/prWork";

/** The daemon's work for ref and the thread that asks, from the stores now. */
export function workNow(ref: PrRef, thread: string): Work {
  const d = pullRequestDetail(pullRequestKey(ref.slug, ref.number));
  const canon = d?.pullRequest.repoSlug ?? "";
  const sources = Object.values(useThreadsStore.getState().byId).map((t) => ({
    id: t.id, createdBy: t.createdBy, owner: t.owner ?? "", resident: t.resident ?? "", archived: t.archivedAtMs !== null,
    activity: t.lastActivityAtMs ?? t.createdAtMs ?? 0,
    links: t.linkedPullRequests.map((l) => ({ slug: l.slug, number: l.number, review: l.role === "review" ? { headSha: l.reviewHeadSha, at: l.reviewedAt ?? 0 } : undefined })),
  }));
  const p = useProjectsStore.getState();
  // Until the projects are read, nothing says that a clone is wanted.
  const clones = p.loaded ? workClones(p.order.map((id) => p.byId[id]?.githubSlug ?? ""), ref.slug, canon) : "";
  return routeWork({ head: d?.pullRequest.headSha ?? "", asker: thread, self: "", threads: workThreads(sources, [ref.slug, canon], ref.number), clones });
}

/** watchPrWork over the stores: the answer now, and each other one after. */
export function fakeWatchPrWork(viewOf: (w: Work) => PrWorkView) {
  return async function* watchPrWork(ref: PrRef, thread: string, signal: AbortSignal): AsyncGenerator<PrWorkView> {
    let wake: (() => void) | null = null;
    let dirty = true;
    const poke = () => {
      dirty = true;
      wake?.();
    };
    const stops = [useThreadsStore.subscribe(poke), useProjectsStore.subscribe(poke), onPullRequestDetails(poke)];
    signal.addEventListener("abort", poke, { once: true });
    // A function: the loop's check of signal would narrow it for the await after.
    const stopped = () => signal.aborted;
    try {
      let last = "";
      while (!stopped()) {
        if (!dirty) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
        wake = null;
        dirty = false;
        if (stopped()) return;
        const now = JSON.stringify(workNow(ref, thread));
        if (now === last) continue;
        last = now;
        yield viewOf(JSON.parse(now) as Work);
      }
    } finally {
      for (const stop of stops) stop();
    }
  };
}
