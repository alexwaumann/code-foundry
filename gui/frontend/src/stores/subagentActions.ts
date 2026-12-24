/**
 * The read-only subagent view's commands (internal/command/commands_agents_view.go), as
 * this window starts them: thread.open --agent from the entry points (the Agent rows' Open,
 * the strip's run names, the thread info card's agent rows), thread.agent.up from the view's way
 * back. Escape reaches thread.agent.up through the registry's keybinding.
 */
import { isStartable, startCommandNamed } from "@/keys/bindings";
import { runCommand, useCommandsStore } from "./commands";
import { leaveSubagent } from "./subagentView";
import { threadContext } from "./threadActions";

export const SUBAGENT_COMMANDS = {
  open: "thread.open",
  up: "thread.agent.up",
} as const;

/** Whether thread.open can start here: the entry points show only then. */
export function useCanOpenAgents(): boolean {
  return useCommandsStore((s) => s.commands.some((c) => c.name === SUBAGENT_COMMANDS.open && isStartable(c)));
}

/** Opens a thread's run: thread.open --agent, which the daemon answers with UiIntent.ShowAgentRun after the thread's tab. */
export function openAgentRun(threadId: string, runId: string): Promise<boolean> {
  return runCommand(SUBAGENT_COMMANDS.open, { thread: threadId, agent: runId }, threadContext(threadId));
}

/**
 * Back to the parent thread: thread.agent.up as the palette runs it (presented in this
 * window). Right after a run opened, the command list may still be the thread's (it is
 * re-listed for the new context after a short debounce): the button then does what the
 * presenter does.
 */
export function goUpFromSubagent(): boolean {
  return startCommandNamed(SUBAGENT_COMMANDS.up) || leaveSubagent();
}
