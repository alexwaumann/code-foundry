// These names route requests and cancellation. The daemon determines the
// required group independently of the shell and the author document.
const groups = {
  "pr.viewer": "pr.read", "pr.dashboard": "pr.read", "pr.branch": "pr.read",
  "pr.detail": "pr.read", "pr.reviewers": "pr.read", "pr.diff": "pr.read",
  "pr.file": "pr.read", "pr.image": "pr.read", "pr.checks": "pr.read",
  "thread.get": "threads.read", "thread.list": "threads.read",
  "project.list": "projects.read", "workspace.list": "projects.read",
} as const;

const watches = new Set<string>(["pr.viewer", "pr.dashboard", "pr.branch", "pr.detail", "pr.reviewers"]);
export const artifactReads = Object.keys(groups);
export type ReadGroup = (typeof groups)[keyof typeof groups];
export function artifactReadGroup(name: string, watch = false): ReadGroup | undefined {
  if (!Object.hasOwn(groups, name) || (watch && !watches.has(name))) return;
  return groups[name as keyof typeof groups];
}
