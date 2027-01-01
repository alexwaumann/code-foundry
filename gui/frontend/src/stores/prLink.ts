/**
 * Linking a pull request to a thread from the window (thread.pr.link): the palette's "Link #142
 * to a Thread" for the pull request in front, its "Link Pull Request to Thread…", which picks the
 * pull request first (thread.pr.link.pick), and thread.pr.link with ask, a page's or a plugin's.
 * Each is a pick in the palette, never a dialog: Go to Thread, ranked as always (the space on
 * screen's first), with what it is for in its chip ("Link #142 to a thread"). A thread that links
 * the pull request already is dimmed with "Linked"; picking it changes nothing, and says so. The
 * page's own ⋯ menu has its own list of the space's threads (the pull-requests plugin's
 * linkThread.tsx), which names the thread itself.
 */
import { links } from "@/lib/pr/useSpaceThreads";
import { notify } from "@/lib/notify";
import { prRefOf, type PrRef } from "@/surfaces/pullrequestTarget";
import { answerAsked, askedArgs, onAskedClose, type AskedDialog } from "./askedDialog";
import { AskedAnswer, answerRefusal, commandRun } from "./askedOpenDialog";
import { getUiContext } from "./context";
import { gotoPick, pickPullRequest, pickThread, useGotoPickStore } from "./gotoPick";
import { useThreadsStore } from "./threads";
import { useUiStore } from "./ui";

/** What the palette's chip says the thread pick is for. It names nobody who asked: what is acted on says enough. */
export const linkPurpose = (pr: PrRef): string => `Link #${String(pr.number)} to a thread`;

/** The thread's name, its id while it has none. */
const nameOf = (id: string): string => useThreadsStore.getState().byId[id]?.name || id;

/**
 * thread.pr.link of pr with thread id, then what it did as a toast: linked, or already linked
 * (the daemon's linked: false). With `asked` the run answers the caller's ask (askedArgs). The
 * pick has closed by then, so a refusal is toasted and told to the caller, whom the daemon's run
 * answers only when it succeeds.
 */
async function link(pr: PrRef, id: string, asked: AskedDialog | null): Promise<void> {
  const end = await commandRun("thread.pr.link", { repo: pr.slug, number: String(pr.number), thread: id, ...askedArgs(asked) });
  if (!end.ok) {
    answerRefusal(asked && new AskedAnswer(asked), end.refusal, `Could not link #${String(pr.number)}`);
    return;
  }
  const res = end.value;
  const out = JSON.parse(res.resultJson || "{}") as { linked?: boolean };
  const name = nameOf(id), n = String(pr.number);
  if (out.linked === false) notify({ level: "neutral", title: "Already linked", description: `“${name}” links #${n} already. Nothing changed.` });
  else notify({ level: "success", title: "Pull request linked", description: `#${n} is linked to “${name}”.` });
}

/**
 * The thread pick for pr: the row picked links it. `asked`: a caller's ask (thread.pr.link with
 * ask), which the link's run answers, which hears declined when the palette closes without a
 * pick, and whose going closes the pick.
 */
export function pickThreadToLink(pr: PrRef, asked: AskedDialog | null = null): void {
  let stop = (): void => undefined;
  pickThread({
    purpose: linkPurpose(pr),
    threadReason: (id) => (links(useThreadsStore.getState().byId, id, pr) ? "Linked" : ""),
    onPick: (id) => {
      stop();
      void link(pr, id, asked);
    },
    onCancel: () => {
      stop();
      answerAsked(asked, "declined");
    },
  });
  if (!asked) return;
  const mine = gotoPick();
  stop = onAskedClose(asked, () => {
    // The caller went: the pick closes, and nobody is told of a cancel.
    if (gotoPick() !== mine) return;
    useGotoPickStore.setState({ pick: null });
    useUiStore.getState().closePalette(true);
  });
}

/** Link Pull Request to Thread…: any pull request the list has, then the thread pick for it. */
export function pickToLink(): void {
  pickPullRequest({
    purpose: "Link a pull request to a thread",
    onPick: (pr) => {
      // The pick of the pull request ends as the palette closes; the thread pick opens after.
      queueMicrotask(() => {
        pickThreadToLink(pr);
      });
    },
  });
}

/** The palette's Link #142 to a Thread: the thread pick for the pull request in front; false with none. */
export function presentLink(): boolean {
  const pr = prRefOf(getUiContext().activePullRequest ?? "");
  if (pr === null) return false;
  queueMicrotask(() => {
    pickThreadToLink(pr);
  });
  return true;
}
