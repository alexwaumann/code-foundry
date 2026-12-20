/**
 * Text for a thread's composer from elsewhere in the app, not sent: a page strip's "Ask
 * Claude" (components/files/PageErrors.tsx), and composer.stage from a page or the CLI
 * (UiIntent.StageComposer). It goes after what the draft already holds, and the thread's
 * prompt takes focus, so the user reads it, edits it and sends it themselves.
 */
import { HOME_KEY } from "@/lib/compose";
import { isWithin } from "@/lib/path";
import { visibleThreadDraftKey } from "./cite";
import { composeIn, composeNoProject, getDraft, updateDraft } from "./compose";
import { openThread } from "./openThread";
import { useProjectsStore } from "./projects";
import { leaveSubagent } from "./subagentView";
import { isThreadShown } from "./thread";
import { useUiStore } from "./ui";

/**
 * Puts text in threadId's composer, after any draft, and shows the thread with its prompt focused.
 * Asked from a tab linked to the thread (its page) the thread is already the window's selection,
 * while its own tab can be behind another or closed, so it is opened either way.
 */
export function putInThreadComposer(threadId: string, text: string): void {
  const key = visibleThreadDraftKey(threadId);
  const cur = getDraft(key).text.trimEnd();
  updateDraft(key, { text: cur ? `${cur}\n\n${text}` : text, error: null });
  // A subagent's view has no prompt: its parent's is where the text went.
  leaveSubagent();
  openThread(threadId);
}

/** The same for the composer of a new thread about the file at `path`: in the project that has it, if one does. */
export function putInNewThreadComposer(path: string, text: string): void {
  const project = Object.values(useProjectsStore.getState().byId).find((p) => p.worktrees.some((w) => isWithin(path, w.path)));
  if (project) composeIn(project.id);
  else composeNoProject();
  const key = project?.id ?? HOME_KEY;
  const cur = getDraft(key).text.trimEnd();
  updateDraft(key, { text: cur ? `${cur}\n\n${text}` : text, error: null });
}

/**
 * composer.stage (UiIntent.StageComposer): puts text in threadId's composer when this
 * window shows the thread, in any of its panes, replacing an empty draft, else on a new line
 * after it. The daemon sends it only while some window does, and tells its caller that the
 * text is there. The prompt takes the keyboard if the thread is the window's selection, so a
 * page or a command elsewhere does not take it from where the user is. False when it did nothing.
 */
export function stageInThreadComposer(threadId: string, text: string): boolean {
  if (!isThreadShown(threadId)) return false;
  const key = visibleThreadDraftKey(threadId);
  const cur = getDraft(key).text.trimEnd();
  updateDraft(key, { text: cur ? `${cur}\n${text}` : text, error: null });
  const { selection } = useUiStore.getState();
  if (selection.kind === "thread" && selection.id === threadId) useUiStore.setState((s) => ({ promptFocusSeq: s.promptFocusSeq + 1 }));
  return true;
}
