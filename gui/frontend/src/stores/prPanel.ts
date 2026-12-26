/**
 * What the app does for a pull request around the page that draws it: open its tab, copy its
 * link, link it to a thread, and the review dialog's submit (components/pr/ReviewDialog), with
 * which review is on its way. Actions are registry commands; components call these, never RPCs.
 */
import { notify } from "@/lib/notify";
import { create } from "zustand";
import type { Verdict } from "@/lib/pr/review";
import { copyText } from "@/lib/clipboard";
import { pullRequestTab, type PrRef } from "@/surfaces/pullrequestTarget";
import { runCommand } from "./commands";
import { pullRequestDetailResource, pullRequestKey } from "./gh";
import { findTab, openTab, type Tab, type TabTarget } from "@/shell/host";
import type { Resource } from "./resource";

interface PrPanelState {
  /** pullRequestKey → the verdict of the pr.review in flight (until the detail shows it): the Review button's busy words. */
  reviewing: Readonly<Record<string, Verdict>>;
}

export const usePrPanelStore = create<PrPanelState>()(() => ({ reviewing: {} }));

/**
 * Opens a pull request's tab: the current selection's (a row on the Pull Requests page or the
 * worktree overview), or a thread's (the sidebar's linked pull request tag, with
 * `focus: false`). Returns false with nothing selected.
 */
export function openPullRequestInPanel(ref: PrRef, target: TabTarget = "current", opts: { focus?: boolean } = {}): boolean {
  return openTab(target, panelPullRequestTab(ref, target), opts);
}

/** The tab to open for a pull request: the one the panel holds, so it keeps the slug it shows, else a new one. */
export function panelPullRequestTab(ref: PrRef, target: TabTarget): Tab {
  const tab = pullRequestTab(ref);
  return findTab(target, tab.id) ?? tab;
}

export const prArgs = (ref: PrRef): Record<string, string> => ({ repo: ref.slug, number: String(ref.number) });

/**
 * pr.review's args. The body is trimmed (the daemon trims it too); an empty approval sends
 * none. `head` is the commit the reviewer was shown: the daemon refuses the review once the
 * pull request has another.
 */
export function reviewArgs(ref: PrRef, verdict: Verdict, body: string, head: string): Record<string, string> {
  const b = body.trim();
  return { ...prArgs(ref), verdict, ...(b === "" ? {} : { body: b }), ...(head === "" ? {} : { head }) };
}

export function pullRequestUrl(ref: PrRef): string {
  return `https://github.com/${ref.slug}/pull/${String(ref.number)}`;
}

/**
 * Resolves once no entry of the keys matching pred is loading (at once when nothing reads
 * them), or after timeoutMs.
 */
export function settled<V, In>(r: Resource<V, In>, pred: (key: string) => boolean, timeoutMs = 15_000): Promise<void> {
  const idle = (entries: Readonly<Record<string, { loading: boolean }>>) => !Object.entries(entries).some(([k, e]) => e.loading && pred(k));
  if (idle(r.store.getState().entries)) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      unsub();
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    const unsub = r.store.subscribe((s) => {
      if (idle(s.entries)) done();
    });
  });
}

/** The verdict of the review being submitted on ref (null: none): the Review button's busy words. */
export function useReviewingVerdict(ref: PrRef): Verdict | null {
  return usePrPanelStore((s) => s.reviewing[pullRequestKey(ref.slug, ref.number)] ?? null);
}

/**
 * The review dialog's submit: pr.review with the verdict, the (trimmed) body and the head
 * commit the reviewer was shown (a push since is a refusal like GitHub's own). The
 * daemon's message is toasted under the command's title ("Approved #N"); a refusal is the
 * generic "Review Pull Request failed" toast with GitHub's message. Either way the detail
 * is read again (the daemon also announces it); on success this waits for that read, so
 * the Review button stays busy until the header's chip and the new review in Comments are
 * there, and a failure returns at once. Returns whether it was submitted; a second call
 * while one runs sends nothing.
 */
export async function submitReview(ref: PrRef, verdict: Verdict, body: string, head: string): Promise<boolean> {
  const key = pullRequestKey(ref.slug, ref.number);
  if (usePrPanelStore.getState().reviewing[key]) return false;
  usePrPanelStore.setState((s) => ({ reviewing: { ...s.reviewing, [key]: verdict } }));
  let ok = false;
  try {
    // The button turns into the header's chip and the review shows in Comments: no success toast.
    ok = await runCommand("pr.review", reviewArgs(ref, verdict, body, head), undefined, { inView: true });
    return ok;
  } finally {
    pullRequestDetailResource.invalidate(key);
    // A failure frees the button at once (the dialog's draft keeps the text for a retry);
    // only a posted review waits for the detail that shows it.
    if (ok) await settled(pullRequestDetailResource, (k) => k === key);
    usePrPanelStore.setState((s) => {
      const { [key]: _done, ...rest } = s.reviewing;
      return { reviewing: rest };
    });
  }
}

/** Menu → Link to this thread: thread.pr.link (a manual link). */
export function linkPullRequestToThread(threadId: string, ref: PrRef): Promise<boolean> {
  return runCommand("thread.pr.link", { thread: threadId, repo: ref.slug, number: String(ref.number) });
}

/** Menu → Copy link (and shift+cmd+c in the panel). */
export async function copyPullRequestLink(ref: PrRef, url = pullRequestUrl(ref)): Promise<void> {
  try {
    await copyText(url);
    notify({ level: "success", title: "Link copied", description: url });
  } catch {
    notify({ level: "error", title: "Copy failed" });
  }
}
