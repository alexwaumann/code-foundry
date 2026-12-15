import type { PageCommands } from "@/pagelib/view";

// The shell alone can act on the private destinations for these commands.
export const prWindowActions = [
  "pr.github.open", "pr.search.open", "pr.link.copy", "pr.link.open", "pr.branch.copy",
  "pr.thread.ask", "pr.thread.link", "pr.thread.explain", "pr.thread.fix", "pr.thread.task",
] as const satisfies readonly (keyof PageCommands)[];

export function isPRWindowAction(name: string) {
  return (prWindowActions as readonly string[]).includes(name);
}
