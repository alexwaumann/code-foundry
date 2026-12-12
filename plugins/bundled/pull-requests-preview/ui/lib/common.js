import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useEffect, useRef, useState } from "react";
import { Check, CircleAlert, CircleCheck, CircleDashed, CircleX, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, X } from "@cf/icons";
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
    const [notice, setNotice] = useState();
    useEffect(() => {
        if (!notice || notice.error)
            return;
        const id = setTimeout(() => setNotice(undefined), 3000);
        return () => clearTimeout(id);
    }, [notice]);
    async function run(name, invoke, success = "") {
        if (lock.current)
            return false;
        lock.current = true;
        setBusy(name);
        setNotice(undefined);
        try {
            const result = await invoke();
            if (!result.ok) {
                if (result.reason !== "declined" && result.reason !== "cancelled") {
                    setNotice({ error: true, message: result.error });
                }
            }
            else if (result.asked || result.exitCode) {
                setNotice({ error: true, message: result.message || "The action did not complete." });
            }
            else {
                if (typeof success === "function")
                    success(result.message, result.data);
                else if (success)
                    setNotice({ error: false, message: success });
                return true;
            }
        }
        catch (err) {
            setNotice({ error: true, message: String(err) });
        }
        finally {
            lock.current = false;
            setBusy("");
        }
        return false;
    }
    const message = notice && (_jsxs("div", { role: notice.error ? "alert" : "status", className: "notice text-body-sm " + (notice.error ? "error" : "success"), children: [notice.error ? _jsx(CircleAlert, {}) : _jsx(Check, {}), notice.message, _jsx("button", { className: "icon", "aria-label": "Dismiss", onClick: () => setNotice(undefined), children: _jsx(X, {}) })] }));
    return { run, busy, message, clear: () => setNotice(undefined) };
}
export function PullIcon({ pr }) {
    if (pr.state === "PULL_REQUEST_STATE_MERGED")
        return _jsx(GitMerge, { className: "merged", "aria-label": "Merged" });
    if (pr.state === "PULL_REQUEST_STATE_CLOSED")
        return _jsx(GitPullRequestClosed, { className: "error", "aria-label": "Closed" });
    if (pr.draft)
        return _jsx(GitPullRequestDraft, { className: "muted", "aria-label": "Draft" });
    return _jsx(GitPullRequest, { className: "success", "aria-label": "Open" });
}
export function Rollup({ pr }) {
    const c = pr.checks;
    if (!c || !c.total)
        return null;
    const summary = [c.passed + " passed", c.failed + " failed", c.pending + " pending", c.skipped + " skipped"].join(", ");
    return _jsxs("span", { className: "rollup", title: summary, "aria-label": summary, children: [c.failed ? _jsx(CircleX, { className: "error" }) : c.total === c.skipped ? _jsx(CircleDashed, { className: "muted" }) : c.pending ? _jsx(CircleDashed, { className: "warning" }) : _jsx(CircleCheck, { className: "success" }), c.total === c.skipped ? "Skipped" : c.passed + "/" + (c.total - c.skipped)] });
}
export function Changes({ pr }) {
    return _jsxs("span", { className: "changes", children: [_jsxs("span", { className: "success", children: ["+", pr.additions] }), " ", _jsxs("span", { className: "error", children: ["\u2212", pr.deletions] })] });
}
export function Time({ value, now }) {
    return value ? _jsx("time", { dateTime: value, title: new Date(value).toLocaleString(), children: age(value, now) }) : null;
}
export function Empty({ title, detail }) {
    return _jsxs("div", { className: "empty", role: "status", children: [_jsx(GitPullRequest, {}), _jsx("h2", { className: "text-heading", children: title }), detail && _jsx("p", { className: "text-body muted", children: detail })] });
}
