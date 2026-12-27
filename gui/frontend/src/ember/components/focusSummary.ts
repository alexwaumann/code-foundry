import type { EmberRequestView, EmberTaskView } from "@/ember/api/ember";
import type { ThreadItemView } from "@/api/thread";
import { splitTaskLinks } from "@/ember/lib/ember";
import { ownMessage } from "@/ember/lib/emberRequests";
import { focusedRequest } from "@/lib/threadDraft";
import { buildTurns } from "@/lib/threadTimeline";
import { parseUserMessage, promptCopyText } from "@/lib/userMessage";
import { structOf } from "@/stores/thread";

function excerpt(text: string) {
  const line = text.trim().replace(/\s+/g, " ");
  return line.length > 240 ? line.slice(0, 239).trimEnd() + "…" : line;
}

/** Only quote a finished answer attributable to this request alone. A steer
 * can change what the answer is about. Work, errors and live text stay out. */
function lastAnswer(id: string, items: readonly ThreadItemView[]) {
  if (!items.some((it) => ownMessage(it) && focusedRequest(it) === id)) return;
  const byId = new Map(items.map((it) => [it.id, it]));
  for (const turn of buildTurns(items.map(structOf)).reverse()) {
    const prompt = byId.get(turn.key);
    if (turn.user.length !== 1 || !prompt || !ownMessage(prompt) || prompt.delivery === "queued" || focusedRequest(prompt) !== id) continue;
    const end = byId.get(turn.end);
    if (end?.kind !== "turnEnd" || end.interrupted || end.isError || turn.body.some((n) => n.type === "steer")) continue;
    const reply = turn.body.flatMap((node) => {
      const it = node.type === "text" && node.final && !node.quiet && byId.get(node.id);
      return it && it.kind === "text" && !it.streaming && !it.apiError && !it.parentToolUseId
        ? splitTaskLinks(it.text).flatMap((p) => p.kind === "md" ? [p.text] : []) : [];
    });
    if (reply.length) return excerpt(reply.join(" "));
  }
}

/** Bounded, editable excerpts, never a guess about a decision or an unsent draft. */
export function focusSummary(request: EmberRequestView, task: EmberTaskView, items: readonly ThreadItemView[]) {
  const answer = lastAnswer(request.itemId, items);
  const decisions = new Set(request.decisionIds);
  const decision = items.filter((it) => decisions.has(it.id) && ownMessage(it) && it.delivery !== "queued").at(-1);
  const note = decision?.kind === "user" ? excerpt(promptCopyText(parseUserMessage(decision.text, decision.composerText, decision.attachments))) : "";
  const outcome = task.state === "done" || task.state === "blocked" || task.state === "cancelled" ? excerpt(task.outcome) : "";
  const lines = [
    outcome && task.title + " · " + outcome,
    note && "Decision · " + note,
    answer && answer !== outcome && "Ember · " + answer,
  ].filter(Boolean);
  return lines.length ? ["Focus summary · " + request.title, ...lines].join("\n") : "";
}
