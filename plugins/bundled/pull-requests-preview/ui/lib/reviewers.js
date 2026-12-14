import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { Button, Popover, PopoverContent, PopoverTrigger, Command, CommandInput, CommandList, CommandGroup, CommandItem } from "@cf/ui";
import { useEffect, useState } from "react";
import { Check, Plus, Users, X } from "@cf/icons";
import { usePreference, useView, view } from "@cf/view";
import { Avatar } from "./images.js";
import { rememberReviewer, reviewAccess, reviewerKey, reviewers, teamLogin } from "./feedback.js";
export function ReviewerPicker(props) {
    return _jsxs(Popover, { children: [_jsx(PopoverTrigger, { asChild: true, children: _jsx(Button, { size: "icon-xs", variant: "ghost", title: "Manage reviewers", "aria-label": "Manage reviewers", disabled: !props.writable || !!props.actions.busy, children: _jsx(Plus, {}) }) }), _jsx(PopoverContent, { align: "start", sideOffset: 4, className: "reviewer-picker w-72 p-0", "aria-label": "Manage reviewers", children: _jsx(ReviewerSearch, { ...props }) })] });
}
function ReviewerSearch(props) {
    const { target, detail, actions, login } = props;
    const [input, setInput] = useState("");
    const [result, setResult] = useState();
    const shared = useView()?.controls?.recentReviewers;
    const [local, setRecent] = usePreference("recentReviewers", []);
    const [confirmed, setConfirmed] = useState(new Map());
    const term = input.trim().replace(/^@/, "");
    const team = teamLogin(target.repo, term);
    const query = term.length < 2 || term.includes("/") ? "" : term;
    const permitted = props.writable && reviewAccess(detail, login).request;
    const { repo, number } = target;
    // Keep results in place during a write. A refresh that reorders people
    // under the pointer can send a second click to a different reviewer.
    useEffect(() => {
        setResult(undefined);
        if (!permitted)
            return;
        const cancel = new AbortController();
        const timer = setTimeout(async () => {
            const reply = await view.read("pr.reviewers", { repo, number, query }, cancel.signal);
            if (cancel.signal.aborted)
                return;
            if (!reply.ok)
                setResult({ query, error: reply.error });
            else if (reply.asked || reply.exitCode)
                setResult({ query, error: reply.message || "Reviewer search unavailable" });
            else
                setResult({ query, candidates: reply.data.candidates });
        }, query ? 250 : 0);
        return () => {
            clearTimeout(timer);
            cancel.abort();
        };
    }, [query, repo, number, login, permitted]);
    const [available, requested] = reviewers(detail.pullRequest.author, detail.reviewers, result?.candidates ?? [], shared ?? local, query || team, team);
    async function toggle(person, requested) {
        if (actions.busy || !permitted)
            return;
        const { kind, login } = person;
        const ok = await actions.run(reviewerKey(person), () => view.invoke("pr.review.request", { ...target, login, kind, requested }), (requested ? "Requested review from @" : "Withdrew request for @") + login);
        if (!ok)
            return;
        setConfirmed(prev => new Map(prev).set(reviewerKey(person), requested));
        if (requested && !shared)
            setRecent(prev => rememberReviewer(prev, person));
    }
    function group(title, rows) {
        if (!rows.length)
            return null;
        return _jsx(CommandGroup, { heading: title, children: rows.map(({ person, requested: pending, label }) => {
                const key = reviewerKey(person);
                const requested = confirmed.get(key) ?? pending;
                const action = requested ? "Withdraw" : label === "Re-request" ? label : "Request";
                return _jsxs("div", { className: "candidate", children: [_jsxs(CommandItem, { value: key, className: "min-w-0 flex-1", "aria-label": action + " review from @" + person.login, disabled: !!actions.busy, onSelect: () => void toggle(person, !requested), children: [person.kind === "team" ? _jsx(Users, {}) : requested ? _jsx(Check, { className: "success" }) : _jsx(Avatar, { login: person.login }), _jsxs("span", { children: [_jsxs("strong", { children: ["@", person.login] }), person.name && _jsx("small", { children: person.name })] }), _jsx("span", { className: "push text-caption", children: actions.busy === key ? "Updating…" : action })] }), !requested && label === "Recent" && _jsx("button", { className: "icon", "aria-label": "Forget @" + person.login, onClick: () => {
                                if (shared)
                                    view.forgetReviewer?.(person.login, person.kind);
                                else
                                    setRecent(prev => prev.filter(p => reviewerKey(p) !== key));
                            }, children: _jsx(X, {}) })] }, key);
            }) });
    }
    return _jsxs(Command, { shouldFilter: false, label: "Manage reviewers", children: [_jsx(CommandInput, { placeholder: "Find people or enter org/team", "aria-label": "Find reviewers", value: input, disabled: !permitted, onValueChange: setInput }), _jsx(CommandList, { children: !permitted ? _jsx("p", { className: "warning", children: "A current, open pull request and write access are required." }) :
                    term.includes("/") && !team ? _jsxs("p", { children: ["Enter a team as ", target.repo.split("/")[0], "/team."] }) :
                        result?.query !== query ? _jsx("p", { role: "status", children: "Finding reviewers\u2026" }) :
                            result.error ? _jsx("p", { role: "alert", className: "error", children: result.error }) : _jsxs(_Fragment, { children: [group(team ? "Team" : query ? "Search results" : "Suggested and recent", available), !available.length && _jsx("p", { role: "status", className: "muted", children: query || team ? "No other matches" : "Type at least two characters to search." }), group("Review requests", requested)] }) })] });
}
