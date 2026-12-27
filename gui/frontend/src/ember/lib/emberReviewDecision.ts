import type { EmberTaskView } from "@/ember/api/ember";
import type { ThreadItemView } from "@/api/thread";
import { ownMessage } from "./emberRequests";

export const decisions = { approve: "Approved", changes: "Changes requested", comment: "Feedback sent" };
export type Decision = keyof typeof decisions;

export function resultKey(task: EmberTaskView): string {
  return task.id + "@" + String(task.updatedAtMs ?? task.doneAtMs ?? 0);
}

/** The chat itself is the record. No second database of approvals, no merge command. */
export function reviewMessage(task: EmberTaskView, requestId: string | undefined, action: Decision, note: string) {
  const first = requestId ? `Review request [${requestId}]` : `Review task [${task.id}]`;
  const result = `${decisions[action]} [${resultKey(task)}]`;
  const feedback = note.trim();
  const summary = `${decisions[action]} · ${task.title}`;
  const instructions = {
    approve: "I accept this result only. This does not authorize merging, publishing or deploying.",
    changes: "Please revise this result using my feedback and bring it back for review.",
    comment: "This is feedback only. Leave the result as it is for now.",
  };
  const message = [summary, feedback].filter(Boolean).join("\n");
  return {
    text: [first, result, instructions[action], feedback].filter(Boolean).join("\n"),
    "composer-text": message,
  };
}

export function reviewIndex(items: readonly ThreadItemView[]) {
  const index = new Map<string, { action: Decision; queued: boolean; itemId: string }>();
  for (const item of items) {
    if (!ownMessage(item)) continue;
    const match = /^Review (?:task|request) \[([^\]\n]+)\]\n(Approved|Changes requested|Feedback sent) \[([^@\]\n]+@\d+)\]\n/.exec(item.text);
    const key = match?.[3];
    if (!key || (item.text.startsWith("Review task") && !key.startsWith(String(match[1]) + "@"))) continue;
    const action = match[2] === decisions.approve ? "approve" : match[2] === decisions.changes ? "changes" : "comment";
    // A later comment doesn't undo a verdict.
    if (action !== "comment" || !index.has(key)) index.set(key, { action, queued: item.delivery === "queued", itemId: item.id });
  }
  return index;
}
