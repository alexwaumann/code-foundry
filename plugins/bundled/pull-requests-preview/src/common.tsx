import { useEffect, useRef, useState } from "react";
import { Check, CircleAlert, CircleCheck, CircleDashed, CircleX, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, X } from "@cf/icons";
import type { HostResult, PullRequest } from "@cf/view";
import { age } from "./model.js";

export function useClock() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(id);
  }, []);
  return now;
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

  async function run<T>(name: string, invoke: () => Promise<HostResult<T>>, success: string | ((message: string, data: T) => void) = "") {
    if (lock.current) return false;
    lock.current = true;
    setBusy(name);
    setNotice(undefined);
    try {
      const result = await invoke();
      if (!result.ok) {
        if (result.reason !== "declined" && result.reason !== "cancelled") {
          setNotice({ error: true, message: result.error });
        }
      } else if (result.asked || result.exitCode) {
        setNotice({ error: true, message: result.message || "The action did not complete." });
      } else {
        if (typeof success === "function") success(result.message, result.data);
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
  return { run, busy, message, clear: () => setNotice(undefined) };
}

export function PullIcon({ pr }: { pr: PullRequest }) {
  if (pr.state === "PULL_REQUEST_STATE_MERGED") return <GitMerge className="merged" aria-label="Merged" />;
  if (pr.state === "PULL_REQUEST_STATE_CLOSED") return <GitPullRequestClosed className="error" aria-label="Closed" />;
  if (pr.draft) return <GitPullRequestDraft className="muted" aria-label="Draft" />;
  return <GitPullRequest className="success" aria-label="Open" />;
}

export function Rollup({ pr }: { pr: PullRequest }) {
  const c = pr.checks;
  if (!c || !c.total) return null;
  const summary = [c.passed + " passed", c.failed + " failed", c.pending + " pending", c.skipped + " skipped"].join(", ");
  return <span className="rollup" title={summary} aria-label={summary}>
    {c.failed ? <CircleX className="error" /> : c.total === c.skipped ? <CircleDashed className="muted" /> : c.pending ? <CircleDashed className="warning" /> : <CircleCheck className="success" />}
    {c.total === c.skipped ? "Skipped" : c.passed + "/" + (c.total - c.skipped)}
  </span>;
}

export function Changes({ pr }: { pr: PullRequest }) {
  return <span className="changes"><span className="success">+{pr.additions}</span> <span className="error">−{pr.deletions}</span></span>;
}

export function Time({ value, now }: { value?: string; now: number }) {
  return value ? <time dateTime={value} title={new Date(value).toLocaleString()}>{age(value, now)}</time> : null;
}

export function Empty({ title, detail }: { title: string; detail?: string }) {
  return <div className="empty" role="status"><GitPullRequest /><h2 className="text-heading">{title}</h2>
    {detail && <p className="text-body muted">{detail}</p>}
  </div>;
}
