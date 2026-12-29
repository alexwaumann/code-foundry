import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, CircleAlert, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, X } from "@cf/icons";
import { copyText, useView, view } from "@cf/view";
import { askEnded, ended } from "./feedback.js";
import { age } from "./model.js";
import { remember } from "./remembered.js";
/** What the pages remember of a repository, in every pull request of it, as useSharedPreference
 * would keep it, but within what the surface may keep (remembered.ts). */
export function useRepositoryPreference(kind, repo, initial) {
    const shared = useView()?.shared;
    const slug = repo.toLowerCase();
    const keptValue = useCallback((values) => values && Object.hasOwn(values, kind + ":" + slug) ? values[kind + ":" + slug] : initial, [initial, kind, slug]);
    const set = useCallback((next) => {
        const kept = view.getSnapshot()?.shared ?? {};
        const value = typeof next === "function" ? next(keptValue(kept)) : next;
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
export async function copied(text) {
    return await copyText(text) ? { ok: true, data: null } : { ok: false, code: "failed", error: "Could not copy" };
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
    async function run(name, invoke, success = "", quiet = ended) {
        if (lock.current)
            return false;
        lock.current = true;
        setBusy(name);
        setNotice(undefined);
        try {
            const result = await invoke();
            if (!result.ok) {
                if (!quiet(result)) {
                    setNotice({ error: true, message: result.error });
                }
            }
            else {
                if (typeof success === "function")
                    success(result.message ?? "", result.data);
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
    /**
     * A call with ask, which waits for the app's dialog: as run, and also quiet when the wait ends
     * with the dialog still the user's (timeout) or with the work they started there going on
     * (running). The dialog, and then this page's watches, show what becomes of it.
     */
    const runAsked = (name, invoke) => run(name, invoke, "", askEnded);
    return {
        run, runAsked, busy, message, fail: (message) => setNotice({ error: true, message }),
        note: (message) => setNotice({ error: false, message }), clear: () => setNotice(undefined),
    };
}
export function PullIcon({ pr }) {
    if (pr.state === "merged")
        return _jsx(GitMerge, { className: "merged", "aria-label": "Merged" });
    if (pr.state === "closed")
        return _jsx(GitPullRequestClosed, { className: "error", "aria-label": "Closed" });
    if (pr.draft)
        return _jsx(GitPullRequestDraft, { className: "muted", "aria-label": "Draft" });
    return _jsx(GitPullRequest, { className: "success", "aria-label": "Open" });
}
export function Changes({ pr }) {
    return _jsxs("span", { className: "changes text-code", children: [_jsxs("span", { className: "success", children: ["+", pr.additions.toLocaleString()] }), " ", _jsxs("span", { className: "error", children: ["\u2212", pr.deletions.toLocaleString()] })] });
}
export function Time({ value, now, relative }) {
    const text = age(value, now);
    return value ? _jsxs("time", { dateTime: value, title: new Date(value).toLocaleString(), children: [text, relative && /^\d+[mhd]$/.test(text) && " ago"] }) : null;
}
/** page: the whole page says it, centred in the pane. */
export function Empty({ title, detail, icon: Icon = GitPullRequest, page, children }) {
    return _jsxs("div", { className: page ? "empty page" : "empty", role: "status", children: [_jsx(Icon, {}), _jsx("h2", { className: "text-heading", children: title }), detail && _jsx("p", { className: "text-body muted", children: detail }), children] });
}
