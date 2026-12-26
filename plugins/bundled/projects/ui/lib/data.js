import { useEffect, useMemo, useState } from "react";
import { useResource, view } from "@cf/view";
/**
 * The reads of the pages, each with only the fields drawn, as model.ts shapes. Components that ask
 * for the same read share one watch, so the index, a page and a row may each call these.
 */
const ms = (iso) => {
    if (!iso)
        return null;
    const t = Date.parse(iso);
    return Number.isNaN(t) ? null : t;
};
const PROJECT_FIELDS = [
    "items.id", "items.name", "items.path", "items.repo", "items.remotes", "items.git", "items.defaultBranch", "items.includeIgnored",
    "items.activity.defaultBranch.branch", "items.activity.defaultBranch.checks", "items.activity.defaultBranch.failing.url", "items.activity.defaultBranch.fetchedAt",
];
export function useProjects() {
    const { data, error } = useResource("project.list", {}, { select: [...PROJECT_FIELDS] });
    return useMemo(() => {
        const list = data?.items.map((p) => {
            const d = p.activity?.defaultBranch;
            return {
                id: p.id,
                name: p.name,
                path: p.path,
                repo: p.repo ?? "",
                remotes: p.remotes,
                git: p.git === true, // left out when false
                defaultBranch: p.defaultBranch ?? "",
                includeIgnored: p.includeIgnored,
                ...(d?.fetchedAt && d.checks
                    ? { checks: { branch: d.branch, rollup: d.checks, failingUrl: d.failing.find((c) => c.url)?.url ?? "" } }
                    : {}),
            };
        });
        return { list, byId: new Map((list ?? []).map((p) => [p.id, p])), ...(error ? { error } : {}) };
    }, [data, error]);
}
export function useWorkspaces() {
    const { data } = useResource("workspace.list", {});
    return useMemo(() => {
        const list = data?.items.map((w) => ({
            id: w.id,
            name: w.name,
            projectIds: w.projectIds,
            rootPath: w.rootPath ?? "",
            rootMissing: w.rootMissing === true,
            defaultPrimary: w.defaultPrimary ?? "",
            managedDir: w.managedDir ?? "",
            instructions: w.instructions ?? "",
            skills: w.skills,
        }));
        return { list, byId: new Map((list ?? []).map((w) => [w.id, w])) };
    }, [data]);
}
const WORKTREE_FIELDS = [
    "items.project", "items.path", "items.main", "items.managed", "items.branch", "items.state", "items.error", "items.readAt",
    "items.status", "items.cleanup", "items.operations.kind", "items.operations.state", "items.operations.endedAt",
];
function status(st) {
    if (!st)
        return undefined;
    return {
        staged: st.staged,
        modified: st.modified,
        untracked: st.untracked,
        conflicted: st.conflicted,
        upstream: st.upstream?.name ?? "",
        ahead: st.upstream?.ahead ?? 0,
        behind: st.upstream?.behind ?? 0,
        baseRef: st.base?.name ?? "",
        baseAhead: st.base?.ahead ?? 0,
        landed: st.base?.landed === true,
        operation: st.operation?.kind ?? "",
    };
}
/** Every checkout of every project (the index's counts and filter), or of one project. */
export function useWorktrees(project) {
    const { data } = useResource("worktree.list", project ? { project } : {}, { select: [...WORKTREE_FIELDS] });
    return useMemo(() => data?.items.map((w) => {
        let fetchedAt = null;
        for (const op of w.operations) {
            const at = op.kind === "fetch" && op.state === "done" ? ms(op.endedAt) : null;
            if (at !== null && (fetchedAt === null || at > fetchedAt))
                fetchedAt = at;
        }
        return {
            project: w.project,
            path: w.path,
            isMain: w.main,
            branch: w.branch ?? "",
            managed: w.managed,
            ...(w.status ? { status: status(w.status) } : {}),
            error: w.state === "stale" || w.state === "unavailable" ? (w.error ?? "") : "",
            readAt: w.state === "cached" || w.state === "stale" ? ms(w.readAt) : null,
            removable: w.cleanup.removable,
            cleanupReason: w.cleanup.reason ?? "",
            held: !!(w.cleanup.heldBy?.thread || w.cleanup.heldBy?.terminal),
            fetchedAt,
        };
    }), [data]);
}
const THREAD_FIELDS = [
    "items.id", "items.name", "items.projectId", "items.projectIds", "items.workspaceId", "items.worktreePath", "items.checkouts",
    "items.archivedAt", "items.state", "items.status", "items.statusChangedAt", "items.createdAt", "items.lastActivityAt",
    "items.branch", "items.createdByThreadId",
];
/** Every thread the user has, archived ones too: a project's Updated counts them, and a leftover's Open “name” of its last one. */
export function useThreadList() {
    const { data } = useResource("thread.list", { archived: "include", limit: 100000 }, { select: [...THREAD_FIELDS] });
    return useMemo(() => data?.items.map((t) => ({
        id: t.id,
        name: t.name || t.id,
        projectId: t.projectId ?? "",
        projectIds: t.projectIds,
        workspaceId: t.workspaceId ?? "",
        worktreePath: t.worktreePath ?? "",
        checkouts: t.checkouts,
        archivedAt: ms(t.archivedAt),
        state: t.state ?? "",
        status: t.status ?? "",
        statusChangedAt: ms(t.statusChangedAt),
        createdAt: ms(t.createdAt),
        lastActivityAt: ms(t.lastActivityAt),
        branch: t.branch ?? "",
        agent: !!t.createdByThreadId,
    })), [data]);
}
export function useTerminals() {
    const { data } = useResource("terminal.list", {}, { select: ["items.cwd", "items.worktreePath", "items.state"] });
    return useMemo(() => data?.items.map((t) => ({ cwd: t.cwd, worktree: t.worktreePath ?? "", running: t.state !== "exited" })), [data]);
}
/** The editors installed, read once per document: they change only when the user installs one. */
let apps = null;
function readApps() {
    apps ??= view.read("file.apps", {}).then((r) => {
        if (!r.ok) {
            // Asked again next time a list opens.
            apps = null;
            return [];
        }
        return r.data.items.map((a) => ({ name: a.name, bundleId: a.bundleId, ...(a.icon ? { icon: `data:${a.icon.mime};base64,${a.icon.contents}` } : {}) }));
    });
    return apps;
}
/** The editors installed, with their icons, for the Open in lists: read when the first list shows. */
export function useApps() {
    const [list, setList] = useState([]);
    useEffect(() => {
        let live = true;
        void readApps().then((a) => {
            if (live)
                setList(a);
        });
        return () => {
            live = false;
        };
    }, []);
    return list;
}
export function useActions(project) {
    const { data } = useResource("action.list", { project }, { select: ["items.id", "items.name", "items.icon", "items.position"] });
    return useMemo(() => data && [...data.items].sort((a, b) => a.position - b.position).map((a) => ({ id: a.id, name: a.name, icon: a.icon })), [data]);
}
/** The pull request on a branch, as the app knows it: the first that pr.list gives. */
export function useBranchPr(repo, branch) {
    const { data } = useResource("pr.list", repo && branch ? { repo, branch } : null, {
        select: ["items.repo", "items.number", "items.title", "items.state", "items.draft", "items.checks"],
    });
    const pr = data?.items[0];
    return useMemo(() => pr ? { repo: pr.repo, number: pr.number, title: pr.title ?? "", state: pr.state ?? "", draft: pr.draft, ...(pr.checks ? { checks: pr.checks } : {}) } : null, [pr]);
}
/** files.include_ignored, the patterns every project's searches include. */
export function useIncludeSetting() {
    const { data } = useResource("settings.get", { keys: ["files.include_ignored"] }, { select: ["items.value"] });
    return useMemo(() => {
        if (!data)
            return undefined;
        const v = data.items[0]?.value;
        const list = Array.isArray(v) ? v : typeof v === "string" ? parseList(v) : [];
        return [...new Set(list.filter((x) => typeof x === "string"))];
    }, [data]);
}
function parseList(v) {
    try {
        const items = JSON.parse(v);
        return Array.isArray(items) ? items : [];
    }
    catch {
        return v.split(",").map((x) => x.trim()).filter(Boolean);
    }
}
