import { useEffect, useRef, useState, type ReactNode } from "react";
import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from "@cf/icons";
import { copyText, view, type PageResult, type PullRequest, type PullRequestTarget } from "@cf/view";
import type { Detail } from "./data.js";
import { askEnded, ended } from "./feedback.js";
import { age } from "./model.js";

export function useClock() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(id);
  }, []);
  return now;
}

/** Copies text, as an action for run. */
export async function copied(text: string): Promise<PageResult<null>> {
  return await copyText(text) ? { ok: true, data: null } : { ok: false, code: "failed", error: "Could not copy" };
}

/**
 * A toast, as the app's own pages give one (notification.post with toast): for a moment, at the
 * app's own time, and in every window of the app, as the app's commands say what they did. A
 * thread gives it the app's Open button, which opens that thread on the user's click.
 */
export function toast(title: string, level: "success" | "error" | "info" = "success", more: { body?: string; thread?: string } = {}): void {
  if (title) void view.invoke("notification.post", { title, level, toast: true, ...(more.body && { body: more.body }), ...(more.thread && { thread: more.thread }) });
}

/**
 * A toast with one button of the page's, its way back ("Undo", "Reopen"): notification.post with
 * action. It answers once the user pressed the button (true), or the toast went without a press
 * (false): the page acts on the press itself, a moment after the click that the toast followed.
 */
export async function offer(title: string, action: string, more: { body?: string } = {}): Promise<boolean> {
  const posted = await view.invoke("notification.post", { title, level: "success", toast: true, action, ...(more.body && { body: more.body }) });
  return posted.ok && posted.data?.action === "pressed";
}

/**
 * The page's actions, one at a time (`busy` is the one running): what one did, or why it could
 * not, is said in a toast. An error that belongs to something still on screen is said beside it.
 */
export function useActions() {
  const lock = useRef(false);
  const [busy, setBusy] = useState("");

  async function run<T>(name: string, invoke: () => Promise<PageResult<T>>, success: string | ((message: string, data: T) => void) = "", quiet = ended) {
    if (lock.current) return false;
    lock.current = true;
    setBusy(name);
    try {
      const result = await invoke();
      if (!result.ok) {
        if (!quiet(result)) toast(result.error, "error");
      } else {
        if (typeof success === "function") success(result.message ?? "", result.data);
        else if (success) toast(success);
        return true;
      }
    } catch (err) {
      toast(String(err), "error");
    } finally {
      lock.current = false;
      setBusy("");
    }
    return false;
  }
  /**
   * A call with ask, which waits for the app's dialog: as run, and also quiet when the wait ends
   * with the dialog still the user's (timeout) or with the work they started there going on
   * (running). The dialog, and then this page's watches, show what becomes of it.
   */
  const runAsked = <T,>(name: string, invoke: () => Promise<PageResult<T>>) => run(name, invoke, "", askEnded);
  return { run, runAsked, busy, fail: (message: string) => toast(message, "error"), note: (message: string) => toast(message) };
}

/** What the page's parts that act on the pull request are given. */
export interface EditorProps {
  target: PullRequestTarget;
  detail: Detail;
  login: string;
  writable: boolean;
  actions: ReturnType<typeof useActions>;
}

export function PullIcon({ pr }: { pr: Pick<PullRequest, "state" | "draft"> }) {
  if (pr.state === "merged") return <GitMerge className="merged" aria-label="Merged" />;
  if (pr.state === "closed") return <GitPullRequestClosed className="error" aria-label="Closed" />;
  if (pr.draft) return <GitPullRequestDraft className="muted" aria-label="Draft" />;
  return <GitPullRequest className="success" aria-label="Open" />;
}

export function Changes({ pr }: { pr: Pick<PullRequest, "additions" | "deletions"> }) {
  return <span className="changes text-code"><span className="success">+{pr.additions.toLocaleString()}</span> <span className="error">−{pr.deletions.toLocaleString()}</span></span>;
}

export function Time({ value, now, relative }: { value?: string; now: number; relative?: boolean }) {
  const text = age(value, now);
  return value ? <time dateTime={value} title={new Date(value).toLocaleString()}>{text}{relative && /^\d+[mhd]$/.test(text) && " ago"}</time> : null;
}

/** page: the whole page says it, centred in the pane. */
export function Empty({ title, detail, icon: Icon = GitPullRequest, page, children }: {
  title: string; detail?: string; icon?: typeof GitPullRequest; page?: boolean; children?: ReactNode;
}) {
  return <div className={page ? "empty page" : "empty"} role="status"><Icon /><h2 className="text-heading">{title}</h2>
    {detail && <p className="text-body muted">{detail}</p>}
    {children}
  </div>;
}
