import { Button } from "@cf/ui";
import { Plus, X } from "@cf/icons";
import { view, type PullRequestReviewer } from "@cf/view";
import type { EditorProps } from "./common.js";

/**
 * "+" by Reviewers: the app's Request a Review dialog for this pull request, where the user finds
 * and picks who to ask, several at once. The dialog says what it did; the page's watch then lists
 * them.
 */
export function RequestReview({ target, actions, writable }: Pick<EditorProps, "target" | "actions" | "writable">) {
  return <Button size="icon-xs" variant="ghost" title="Request a review" aria-label="Request a review"
    disabled={!writable || !!actions.busy}
    onClick={() => void actions.runAsked("request-review", () => view.invoke("pr.request-review", target, { ask: true }))}><Plus /></Button>;
}

/**
 * × on a review request in the list, shown on hover and on keyboard focus: takes the request back
 * at once, and says so in the app's toast with Undo, which asks them again. The post answers once
 * the user pressed Undo or the toast went (notification.post with action).
 */
export function Withdraw({ reviewer, target, actions, writable }: { reviewer: PullRequestReviewer } & Pick<EditorProps, "target" | "actions" | "writable">) {
  const { login, kind } = reviewer;
  const key = kind + ":" + login.toLowerCase();
  async function withdraw() {
    const ok = await actions.run("withdraw:" + key, () => view.invoke("pr.request-review", { ...target, login, kind, requested: false }));
    if (!ok) return;
    const posted = await view.invoke("notification.post", { title: "Review request withdrawn", body: login + " on #" + target.number, level: "success", toast: true, action: "Undo" });
    if (posted.ok && posted.data?.action === "pressed") {
      void actions.run("request:" + key, () => view.invoke("pr.request-review", { ...target, login, kind }));
    }
  }
  return <button className="withdraw icon" title={"Withdraw the request for " + login} aria-label={"Withdraw the review request for " + login}
    disabled={!writable || !!actions.busy} onClick={() => void withdraw()}><X /></button>;
}
