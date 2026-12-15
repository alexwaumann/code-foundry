import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronRight, ExternalLink } from "@cf/icons";
import { Collapsible, CollapsibleContent, CollapsibleTrigger, ListBox, Tip } from "@cf/ui";
import { view } from "@cf/view";
import { IconButton } from "./buttons.js";
import { age, commitRows, count, ROW } from "./rows.js";
import { useNow } from "./useNow.js";
const HEADING = 32;
export const commitsHeight = (commits, height, beside, open) => HEADING + (open ? commitRows(commits, height, beside) * ROW : 0);
/** The commits between two sides, read again when `stamp` is another one. The last ones stay until then. Null reads nothing. */
export function useCommits(target, stamp) {
    const key = JSON.stringify(target);
    const [read, setRead] = useState(null);
    const [again, setAgain] = useState(0);
    useEffect(() => {
        const asked = JSON.parse(key);
        if (!asked || stamp === null)
            return;
        const stop = new AbortController();
        void view.read("git.log", asked, stop.signal).then((result) => {
            if (!stop.signal.aborted && result.ok && !result.asked)
                setRead({ of: key, log: result.data });
        });
        return () => stop.abort();
    }, [key, stamp, again]);
    const reload = useCallback(() => setAgain((n) => n + 1), []);
    return { log: read?.of === key ? read.log : null, reload };
}
const subjectOf = ({ subject }) => subject || "(no message)";
function Age({ at }) {
    const now = useNow();
    return at ? _jsx(Tip, { label: new Date(at).toLocaleString(), children: _jsx("span", { className: "age text-caption", children: age(at, now) }) }) : null;
}
/** The commits of the comparison. One that is picked is compared with its parent, and the list stays as it is. */
export function CommitList({ log: { commits, total }, current, open, onOpen, onPick, beside, height }) {
    const shas = useMemo(() => commits.map(({ commit }) => commit), [commits]);
    const bySha = useMemo(() => new Map(commits.map((commit) => [commit.commit, commit])), [commits]);
    const pick = useCallback((sha) => { const commit = bySha.get(sha); if (commit)
        onPick(commit); }, [bySha, onPick]);
    return _jsxs(Collapsible, { className: "commits", open: open, onOpenChange: onOpen, children: [_jsxs(CollapsibleTrigger, { className: "heading text-body-sm", children: [_jsx(ChevronRight, {}), "Commits", _jsx("span", { className: "place text-caption", children: total })] }), _jsxs(CollapsibleContent, { children: [_jsx("div", { className: "list", children: _jsx(ListBox, { label: "Commits", items: shas, current: current, onPick: pick, rowHeight: ROW, maxHeight: commitRows(commits.length, height, beside) * ROW, tip: (sha) => { const commit = bySha.get(sha); return commit && { label: subjectOf(commit), whenTruncated: true }; }, renderItem: (sha) => {
                                const commit = bySha.get(sha);
                                return commit && _jsxs(_Fragment, { children: [_jsx("span", { className: "subject", children: subjectOf(commit) }), _jsx("span", { className: "sha text-caption-sm", children: commit.shortCommit }), _jsx(Age, { at: commit.authoredAt })] });
                            } }) }), total > commits.length && _jsxs("p", { className: "foot text-caption-sm", children: ["First ", commits.length, " of ", count(total, "commit")] })] })] });
}
/** Above the diff of one commit: its message, and the way to it on GitHub. */
export function CommitBand({ projectId, worktree, sha, commit, onUrl }) {
    const [details, setDetails] = useState(null);
    const [slug, setSlug] = useState("");
    useEffect(() => {
        const stop = new AbortController();
        void view.read("git.commit", { projectId, worktree, commit: sha }, stop.signal).then((result) => { if (!stop.signal.aborted && result.ok && !result.asked)
            setDetails(result.data); });
        void view.read("project.list", {}, stop.signal).then((result) => { if (!stop.signal.aborted && result.ok && !result.asked)
            setSlug(result.data.projects.find(({ id }) => id === projectId)?.githubSlug ?? ""); });
        return () => stop.abort();
    }, [projectId, worktree, sha]);
    const shown = details ?? commit;
    return _jsxs("section", { className: "commit", "aria-label": "Commit", children: [_jsxs("div", { className: "line", children: [_jsx(Tip, { label: shown ? subjectOf(shown) : "", whenTruncated: true, maxLines: 8, children: _jsx("p", { className: "subject text-body-sm", children: shown && subjectOf(shown) }) }), _jsx("span", { className: "sha text-caption-sm", children: shown?.shortCommit ?? sha.slice(0, 7) }), _jsx(Age, { at: shown?.authoredAt }), slug && _jsx(IconButton, { icon: ExternalLink, label: "Open on GitHub", onClick: () => onUrl(`https://github.com/${slug}/commit/${sha}`) })] }), shown?.shallow && _jsx("p", { className: "text-caption", children: "This clone stops here, so its parent is not on this machine and every file reads as added." }), details?.body && _jsx("p", { className: "body text-caption", children: details.body })] });
}
