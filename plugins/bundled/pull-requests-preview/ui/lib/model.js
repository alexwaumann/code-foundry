export function target(pr) {
    return { repo: pr.repo, number: pr.number };
}
/** The pull request's page on GitHub. */
export function address({ repo, number }) {
    return "https://github.com/" + repo + "/pull/" + number;
}
export function key(pr) {
    return pr.repo.toLowerCase() + "#" + pr.number;
}
export const sections = {
    needs: "Needs your review",
    reviewed: "Reviewed by you",
    authored: "Your pull requests",
    projects: "Everything else open",
    merged: "Merged · 7 days",
};
export const groups = Object.keys(sections);
export function statusLabel(label) {
    return label.replace(/^Checks /, "CI ");
}
export function state(pr) {
    function status(label, tone = "muted", rank = 6) {
        return { label, tone, rank };
    }
    const checks = pr.checks;
    const running = checks && (checks.pending > 0 || checks.state === "pending" || checks.state === "expected");
    const merge = pr.mergeStatus;
    const { decision, requested, latest } = pr.review;
    if (pr.state === "merged")
        return status("Merged", "merged");
    if (pr.state === "closed")
        return status("Closed", "error");
    if (pr.mergeable === "conflicting" || merge === "dirty")
        return status("Conflicts", "error", 1);
    if (checks && (checks.failed || checks.state === "error" || checks.state === "failure"))
        return status("Checks failing", "error", 2);
    if (decision === "changes-requested")
        return status("Changes requested", "error", 3);
    if (merge === "behind")
        return status("Behind base", "warning", 4);
    if (merge === "blocked" && !pr.draft && decision !== "review-required" && !running)
        return status("Blocked", "warning", 5);
    if (pr.draft)
        return status("Draft");
    if (pr.partial)
        return status("Partial data");
    // Counted by GitHub where it was: the lists have the first few.
    const asked = requested.total ?? requested.items.length, reviewed = latest.total ?? latest.items.length;
    if (asked && decision !== "approved")
        return status("Awaiting review · " + asked);
    if (!asked && !reviewed && decision !== "approved")
        return status("No reviewers");
    if (running)
        return status("Checks running", "warning");
    if (decision !== "review-required" &&
        (merge === "clean" || merge === "has-hooks" || merge === "unstable"))
        return status("Ready to merge", "success");
    return status("Open");
}
function time(value) {
    return value ? Date.parse(value) || 0 : 0;
}
export function queues(d) {
    const viewer = d.account?.login.toLowerCase();
    const rows = { needs: [], authored: [], reviewed: [], projects: [], merged: [] };
    const row = (pr, reason) => ({ pr, reason, status: state(pr) });
    const seen = new Set();
    function include(pr) {
        if (seen.has(key(pr)))
            return false;
        seen.add(key(pr));
        return true;
    }
    for (const pr of d.reviewRequested.items) {
        if (include(pr)) {
            // A request of the viewer's own may be past the first few: only a whole list says it is a team's.
            const { requested } = pr.review;
            const team = viewer && requested.items.length && !requested.more && !requested.items.some(r => r.kind === "user" && r.login.toLowerCase() === viewer);
            rows.needs.push(row(pr, team ? "Team request" : "Requested"));
        }
    }
    for (const pr of d.reviewed.items) {
        if (!include(pr))
            continue;
        const mine = pr.review.latest.items.find(r => r.author?.login?.toLowerCase() === viewer);
        if (mine && pr.head.sha && mine.commitSha !== pr.head.sha)
            rows.needs.push(row(pr, "New commits"));
        else if (mine?.state === "dismissed")
            rows.needs.push(row(pr, "Dismissed"));
        else
            rows.reviewed.push(row(pr, mine?.state === "approved" ? "Approved" :
                mine?.state === "changes-requested" ? "Changes requested" : "Commented"));
    }
    // An author may also appear in the reviewed list. Only the project
    // section excludes every PR already present in a personal queue.
    const authored = new Set();
    for (const pr of d.authored.items) {
        if (!authored.has(key(pr)))
            rows.authored.push(row(pr));
        authored.add(key(pr));
        seen.add(key(pr));
    }
    for (const pr of d.projectOpen?.items ?? []) {
        if (!include(pr))
            continue;
        const entry = row(pr);
        if (entry.status.label === "Ready to merge")
            entry.status.label = pr.review.decision === "approved" ? "Approved" : "Mergeable";
        rows.projects.push(entry);
    }
    seen.clear();
    for (const pr of d.recentlyMerged.items)
        if (include(pr))
            rows.merged.push({ ...row(pr), involved: true });
    // GitHub returns only the first of the viewer's merges: one that they wrote is theirs without that.
    for (const pr of d.projectMerged?.items ?? [])
        if (include(pr))
            rows.merged.push({ ...row(pr), involved: !!viewer && pr.author?.login.toLowerCase() === viewer });
    for (const section of groups) {
        rows[section].sort((a, b) => {
            if (section === "merged")
                return time(b.pr.mergedAt) - time(a.pr.mergedAt);
            if (section === "authored" && a.status.rank !== b.status.rank)
                return a.status.rank - b.status.rank;
            return time(b.pr.updatedAt) - time(a.pr.updatedAt);
        });
    }
    return rows;
}
export function filtered(rows, query, repo, attention) {
    const words = query.trim().toLowerCase().split(/\s+/);
    const matches = { ...rows };
    for (const group of groups) {
        matches[group] = rows[group].filter(({ pr, reason, status }) => {
            if (repo && pr.repo.toLowerCase() !== repo.toLowerCase())
                return false;
            if (attention && group !== "needs" && !(group === "authored" && status.rank <= 5))
                return false;
            const text = [key(pr), pr.title, "@" + (pr.author?.login ?? ""), pr.head.branch, reason, status.label, statusLabel(status.label)].join(" ").toLowerCase();
            return words.every(word => text.includes(word));
        });
    }
    return matches;
}
function comments(d) {
    const ids = new Set(d.reviewThreads.items.flatMap(thread => thread.comments.items.map(c => c.id)));
    return d.comments.items.filter(c => !c.id || !ids.has(c.id))
        .map((comment, index) => ({
        kind: "comment", id: "comment-" + (comment.id || index), at: comment.createdAt, comment,
        rank: comment.kind === "review" ? 4 : 3,
    }));
}
function ordered(rows, oldest) {
    const dir = oldest ? 1 : -1;
    const date = (row) => time(row.at) || (row.rank === 5 ? Number.MAX_SAFE_INTEGER : null);
    return rows.sort((a, b) => {
        const left = date(a), right = date(b);
        if (left === null || right === null)
            return left === right ? 0 : left === null ? 1 : -1;
        return dir * (left - right || a.rank - b.rank);
    });
}
export function conversation(d, oldest = false) {
    const threads = d.reviewThreads.items.map(thread => ({
        kind: "thread", id: "thread-" + thread.id, at: thread.comments.items[0]?.createdAt, thread, rank: 3,
    }));
    return ordered([...comments(d).map(c => ({ ...c, rank: 3 })), ...threads], oldest);
}
export function activity(d, oldest = false) {
    const pr = d.pullRequest;
    const events = [
        { kind: "event", id: "opened", label: "Pull request opened", actor: pr.author?.login, at: pr.createdAt, rank: 1 },
    ];
    if (pr.state === "merged") {
        events.push({ kind: "event", id: "merged", label: "Pull request merged", actor: d.mergedBy?.login, at: pr.mergedAt || d.closedAt, rank: 5 });
    }
    else if (pr.state === "closed") {
        events.push({ kind: "event", id: "closed", label: "Pull request closed", at: d.closedAt, rank: 5 });
    }
    const commits = d.commit.commits.items.map(commit => ({
        kind: "commit", id: "commit-" + commit.sha, at: commit.committedAt, commit, rank: 2,
    }));
    return ordered([...comments(d), ...commits, ...events], oldest);
}
export function age(value, now) {
    if (!value || !time(value))
        return "";
    const minutes = Math.max(0, Math.floor((now - time(value)) / 60000));
    if (!minutes)
        return "now";
    if (minutes < 60)
        return minutes + "m";
    if (minutes < 1440)
        return Math.floor(minutes / 60) + "h";
    if (minutes < 10080)
        return Math.floor(minutes / 1440) + "d";
    return new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
export function matchingFiles(files, query) {
    const term = query.trim().toLowerCase();
    return term ? files.filter(f => f.path.toLowerCase().includes(term) || f.oldPath?.toLowerCase().includes(term)) : files;
}
