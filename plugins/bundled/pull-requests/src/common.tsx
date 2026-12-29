import { useCallback, useEffect, useRef, useState, type ReactNode, type SetStateAction } from "react";
import { Check, CircleAlert, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, X } from "@cf/icons";
import { copyText, useView, view, type PageResult, type PullRequest } from "@cf/view";
import { askEnded, ended } from "./feedback.js";
import { age } from "./model.js";
import { remember, type Kept, type RepositoryValue } from "./remembered.js";

/** What the pages remember of a repository, in every pull request of it, as useSharedPreference
 * would keep it, but within what the surface may keep (remembered.ts). */
export function useRepositoryPreference<T>(kind: RepositoryValue, repo: string, initial: T): [T, (next: SetStateAction<T>) => void] {
  const shared = useView()?.shared;
  const slug = repo.toLowerCase();
  const keptValue = useCallback((values: Kept | undefined) => values && Object.hasOwn(values, kind + ":" + slug) ? values[kind + ":" + slug] as T : initial, [initial, kind, slug]);
  const set = useCallback((next: SetStateAction<T>) => {
    const kept = view.getSnapshot()?.shared ?? {};
    const value = typeof next === "function" ? (next as (prev: T) => T)(keptValue(kept)) : next;
    void view.rememberShared?.(remember(kept, kind, slug, value));
  }, [kind, keptValue, slug]);
  return [keptValue(shared), set];
}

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

export function useActions() {
  const lock = useRef(false);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState<{ message: string; error: boolean }>();
  useEffect(() => {
    if (!notice || notice.error) return;
    const id = setTimeout(() => setNotice(undefined), 3000);
    return () => clearTimeout(id);
  }, [notice]);

  async function run<T>(name: string, invoke: () => Promise<PageResult<T>>, success: string | ((message: string, data: T) => void) = "", quiet = ended) {
    if (lock.current) return false;
    lock.current = true;
    setBusy(name);
    setNotice(undefined);
    try {
      const result = await invoke();
      if (!result.ok) {
        if (!quiet(result)) {
          setNotice({ error: true, message: result.error });
        }
      } else {
        if (typeof success === "function") success(result.message ?? "", result.data);
        else if (success) setNotice({ error: false, message: success });
        return true;
      }
    } catch (err) {
      setNotice({ error: true, message: String(err) });
    } finally {
      lock.current = false;
      setBusy("");
    }
    return false;
  }
  const message = notice && (
    <div role={notice.error ? "alert" : "status"} className={"notice text-body-sm " + (notice.error ? "error" : "success")}>
      {notice.error ? <CircleAlert /> : <Check />}{notice.message}
      <button className="icon" aria-label="Dismiss" onClick={() => setNotice(undefined)}><X /></button>
    </div>
  );
  /**
   * A call with ask, which waits for the app's dialog: as run, and also quiet when the wait ends
   * with the dialog still the user's (timeout) or with the work they started there going on
   * (running). The dialog, and then this page's watches, show what becomes of it.
   */
  const runAsked = <T,>(name: string, invoke: () => Promise<PageResult<T>>) => run(name, invoke, "", askEnded);
  return {
    run, runAsked, busy, message, fail: (message: string) => setNotice({ error: true, message }),
    note: (message: string) => setNotice({ error: false, message }), clear: () => setNotice(undefined),
  };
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
