import { ConnectError } from "@connectrpc/connect";
import { GitOpKind, GitOpSchema, GitOpState, type GitOp, type GitOpsEvent } from "@/gen/codefoundry/v1/gitops_pb";
import type { DaemonConnection } from "./endpoint";
import { read } from "./reads";

export type GitOpKindView = "fetch" | "pull" | "push" | "pr-create" | "pr-open" | "open-editor" | "reveal" | "open-url" | "unknown";
export type GitOpStateView = "queued" | "running" | "succeeded" | "failed" | "unknown";

/** View model for one git/gh operation (the EventService gitops source). Generated types stay in src/api. */
export interface GitOpView {
  id: string;
  kind: GitOpKindView;
  state: GitOpStateView;
  title: string;
  worktreePath: string;
  projectId: string;
  branch: string;
  durationMs: number;
  summary: string;
  output: string;
  url: string;
}

export type GitOpsEventView =
  | { kind: "snapshot"; ops: GitOpView[] }
  | { kind: "queued" | "started" | "finished"; op: GitOpView };

const kindMap: Record<GitOpKind, GitOpKindView> = {
  [GitOpKind.UNSPECIFIED]: "unknown",
  [GitOpKind.FETCH]: "fetch",
  [GitOpKind.PULL]: "pull",
  [GitOpKind.PUSH]: "push",
  [GitOpKind.PR_CREATE]: "pr-create",
  [GitOpKind.PR_OPEN]: "pr-open",
  [GitOpKind.OPEN_EDITOR]: "open-editor",
  [GitOpKind.REVEAL]: "reveal",
  [GitOpKind.OPEN_URL]: "open-url",
};

const stateMap: Record<GitOpState, GitOpStateView> = {
  [GitOpState.UNSPECIFIED]: "unknown",
  [GitOpState.QUEUED]: "queued",
  [GitOpState.RUNNING]: "running",
  [GitOpState.SUCCEEDED]: "succeeded",
  [GitOpState.FAILED]: "failed",
};

export function toGitOpView(o: GitOp): GitOpView {
  return {
    id: o.id,
    kind: kindMap[o.kind],
    state: stateMap[o.state],
    title: o.title,
    worktreePath: o.worktreePath,
    projectId: o.projectId,
    branch: o.branch,
    durationMs: Number(o.durationMs),
    summary: o.summary,
    output: o.output,
    url: o.url,
  };
}

export function toGitOpsEventView(e: GitOpsEvent): GitOpsEventView | null {
  const ev = e.event;
  switch (ev.case) {
    case "snapshot":
      return { kind: "snapshot", ops: ev.value.ops.map(toGitOpView) };
    case "queued":
    case "started":
    case "finished":
      return { kind: ev.case, op: toGitOpView(ev.value) };
    default:
      return null;
  }
}

/** The kinds a git verb's GitOperation result has (pageapi.GitOpKind). */
const GIT_OP_KINDS: ReadonlySet<string> = new Set(["fetch", "pull", "push", "pr-create", "pr-open"]);

/**
 * True when a command's result is a git operation (git.push, pr.create and the like print a
 * GitOperation). The operation's own toast (from gitops events) reports it, so the generic
 * command toast would be a duplicate.
 */
export function isGitOpResult(resultJson: string): boolean {
  if (!resultJson) return false;
  try {
    const op = JSON.parse(resultJson) as { id?: unknown; kind?: unknown } | null;
    return typeof op?.id === "string" && op.id !== "" && typeof op.kind === "string" && GIT_OP_KINDS.has(op.kind);
  } catch {
    return false;
  }
}

/** True when a command failed because its git operation failed (the error carries the GitOp). */
export function isGitOpFailure(err: unknown): boolean {
  return err instanceof ConnectError && err.findDetails(GitOpSchema).length > 0;
}

/** An editor installed as an app bundle: what "Open in <app>" offers (file.open-in --app takes bundleId). */
export interface EditorAppView {
  name: string;
  bundleId: string;
  path: string;
}

/** Finder's bundle id: file.apps always has it. */
export const FINDER_BUNDLE_ID = "com.apple.finder";

/**
 * file.apps: Finder's and the installed editors' icons, read by the daemon from the app
 * bundles, as bundle id → PNG data URL. An id without an icon is absent.
 */
export async function listAppIcons(conn?: DaemonConnection, signal?: AbortSignal): Promise<Map<string, string>> {
  const { items } = await read("file.apps", {}, { conn, signal });
  return new Map(items.flatMap((a) => (a.icon ? [[a.bundleId, `data:${a.icon.mime};base64,${a.icon.contents}`] as const] : [])));
}

/** file.apps without their icons: the installed editors, in the daemon's order (cached there; refresh looks again). */
export async function listEditorApps(refresh = false, conn?: DaemonConnection, signal?: AbortSignal): Promise<EditorAppView[]> {
  const { items } = await read("file.apps", { refresh }, { conn, signal, select: ["items.name", "items.bundleId", "items.path"] });
  return items.filter((a) => a.bundleId !== FINDER_BUNDLE_ID).map((a) => ({ name: a.name, bundleId: a.bundleId, path: a.path }));
}
