import type { ArtifactCapability, PageCommands } from "@/pagelib/view";

// The shell alone can act on the private destinations for these commands.
export const prWindowActions = {
  "pr.github.open": "pr.read", "pr.search.open": "pr.read", "pr.link.copy": "pr.read",
  "pr.link.open": "pr.read", "pr.branch.copy": "pr.read",
  "pr.thread.ask": "pr.tasks", "pr.thread.link": "pr.tasks", "pr.thread.explain": "pr.tasks",
  "pr.thread.fix": "pr.tasks", "pr.thread.task": "pr.tasks",
} as const satisfies Partial<Record<keyof PageCommands, ArtifactCapability>>;

export function isPRWindowAction(name: string) {
  return Object.hasOwn(prWindowActions, name);
}
