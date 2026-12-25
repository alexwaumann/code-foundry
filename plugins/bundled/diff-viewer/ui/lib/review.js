import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useEffect, useRef, useState } from "react";
import { CircleCheck, CircleX, Eye, MessageSquare } from "@cf/icons";
import { Button } from "@cf/ui";
import { useDraft, useResource, view } from "@cf/view";
/** What the button says while GitHub takes the review. */
const busyWords = { approve: "Approving…", "request-changes": "Requesting changes…", comment: "Commenting…" };
const given = {
    approved: { verdict: "approve", label: "You approved", icon: CircleCheck },
    "changes-requested": { verdict: "request-changes", label: "You requested changes", icon: CircleX },
    commented: { verdict: "comment", label: "You commented", icon: MessageSquare },
};
const fields = [
    "viewer.canUpdate", "pullRequest.state", "pullRequest.title", "pullRequest.author.login",
    "reviewers.items.login", "reviewers.items.kind", "reviewers.items.requested", "reviewers.items.state",
];
/** The reader's review of the pull request, written in the app's dialog. Shown to those that GitHub takes one from. It is of `head`, the commit whose diff they see, whatever was pushed since. */
export function Review({ target, head, onProblem }) {
    const login = useResource("pr.list", { relation: "authored" }, { select: ["account.login"] }).data?.account?.login.toLowerCase() ?? "";
    const detail = useResource("pr.get", target, { select: fields }).data;
    const [draft, setDraft] = useDraft("review", null);
    const [busy, setBusy] = useState(null);
    const asking = useRef(null);
    useEffect(() => () => asking.current?.abort(), []);
    const pr = detail?.pullRequest;
    const me = login ? detail?.reviewers.items.find((one) => one.kind === "user" && one.login.toLowerCase() === login) : undefined;
    if (head === undefined || !pr || pr.state !== "open" || !view.dialogs || !(detail.viewer.canUpdate || me?.requested))
        return null;
    const mine = me?.requested ? undefined : given[me?.state ?? ""];
    const own = login !== "" && pr.author?.login.toLowerCase() === login;
    const write = async (dialogs) => {
        if (asking.current)
            return;
        onProblem("");
        const { signal } = asking.current = new AbortController();
        const answer = await dialogs.open({
            id: "review", kind: "compose", title: "Review", subject: `${target.repo} #${target.number}`, description: pr.title?.slice(0, 500) ?? "Pull request", confirm: "Submit comment", markdown: true,
            draftContext: `@${login} · ${head}`, placeholder: "Leave a comment",
            choices: [
                { id: "comment", label: "Comment", confirm: "Submit comment", placeholder: "Leave a comment" },
                { id: "approve", label: "Approve", confirm: "Approve", tone: "success", optionalText: true, disabled: own, placeholder: "Optional comment" },
                { id: "request-changes", label: "Request changes", confirm: "Request changes", tone: "danger", disabled: own, placeholder: "What needs to change before this merges?" },
            ],
            ...(own && { note: "You can’t approve or request changes on your own pull request." }),
        }, draft ?? { text: "", choice: own ? "comment" : mine?.verdict ?? "approve" }, { signal });
        asking.current = null;
        if (signal.aborted)
            return;
        if (!answer.ok) {
            if (answer.discarded)
                setDraft(null);
            else if (answer.code !== "declined" && answer.code !== "cancelled")
                onProblem(answer.error);
            return;
        }
        // Kept until GitHub has it.
        setDraft(answer.data);
        const verdict = answer.data.choice;
        setBusy(verdict);
        const result = await view.invoke("pr.review", { ...target, verdict, body: answer.data.text.trim(), head });
        setBusy(null);
        if (result.ok)
            setDraft(null);
        else
            onProblem(result.error);
    };
    const Icon = mine?.icon ?? Eye;
    return _jsxs(Button, { size: "xs", variant: me?.requested ? "default" : "outline", className: `review ${mine?.verdict ?? ""}`, "aria-haspopup": "dialog", disabled: busy !== null, "aria-busy": busy !== null || undefined, onClick: () => void write(view.dialogs), children: [_jsx(Icon, {}), busy ? busyWords[busy] : mine?.label ?? "Review"] });
}
