// What a trusted page may read. The daemon checks its own list again.
export const artifactReads: readonly string[] = [
  "pr.viewer", "pr.dashboard", "pr.branch", "pr.detail", "pr.reviewers", "pr.diff",
  "pr.file", "pr.image", "pr.checks",
  "thread.get", "thread.list", "project.list", "workspace.list",
];
const watches = new Set(["pr.viewer", "pr.dashboard", "pr.branch", "pr.detail", "pr.reviewers"]);

export function isArtifactRead(name: string, watch = false): boolean {
  return watch ? watches.has(name) : artifactReads.includes(name);
}
