import type { EmberRequestView, EmberTaskView } from "@/ember/api/ember";
import type { ThreadItemView } from "@/api/thread";
import { parseUserMessage, promptCopyText } from "@/lib/userMessage";

const date = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" });

const fullDate = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
const weekday = new Intl.DateTimeFormat("en", { weekday: "long" });

/** Local calendar days, independent of whether a clock change shortened this week. */
function calendarDay(at: number) {
  const day = new Date(at);
  return Date.UTC(day.getFullYear(), day.getMonth(), day.getDate()) / 86_400_000;
}

function dateTerms(at: number | null, today: number) {
  if (at === null) return "";
  const days = today - calendarDay(at);
  const relative = days === 0 ? "today" : days === 1 ? "yesterday" : "";
  const last = days > 0 && days <= 7 ? "last " + weekday.format(at) : "";
  return [fullDate.format(at), relative, last].join(" ");
}

export function ownMessage(item: ThreadItemView): item is Extract<ThreadItemView, { kind: "user" }> {
  return item.kind === "user" && !item.wake && !item.from && !item.parentToolUseId && !item.streaming && item.delivery !== "unsent";
}

interface RequestNote { id: string; text: string; decision: boolean }

/** The board owns the links. The conversation owns the words and their order. */
export function requestIndex(requests: readonly EmberRequestView[], tasks: readonly EmberTaskView[], items: readonly ThreadItemView[], now = Date.now()) {
  const today = calendarDay(now);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const pieces = new Map<string, EmberTaskView[]>();
  for (const t of tasks) {
    if (!t.parentId) continue;
    const group = pieces.get(t.parentId) ?? [];
    group.push(t);
    pieces.set(t.parentId, group);
  }
  const prompts = new Map<string, string>();
  const notes = new Map<string, RequestNote[]>();
  const links = new Map<string, { requestId: string; decision: boolean }>();
  for (const r of requests) {
    for (const id of r.followupIds) links.set(id, { requestId: r.id, decision: false });
    for (const id of r.decisionIds) links.set(id, { requestId: r.id, decision: true });
  }
  const ids = new Set(requests.map((r) => r.itemId));
  for (const it of items) {
    if (!ownMessage(it) || it.delivery === "queued") continue;
    const link = links.get(it.id);
    if (!ids.has(it.id) && !link) continue;
    const text = promptCopyText(parseUserMessage(it.text, it.composerText, it.attachments)).trim();
    if (ids.has(it.id)) prompts.set(it.id, text);
    if (link) {
      const messages = notes.get(link.requestId) ?? [];
      messages.push({ id: it.id, text, decision: link.decision });
      notes.set(link.requestId, messages);
    }
  }
  return requests.map((request) => {
    const prompt = prompts.get(request.itemId);
    const work = request.taskIds.flatMap((id) => byId.get(id) ?? []);
    const messages = notes.get(request.id) ?? [];
    const at = request.createdAtMs === null ? "" : date.format(request.createdAtMs);
    const all = work.flatMap((t) => [t, ...(pieces.get(t.id) ?? [])]);
    const terms = [request.title, at, dateTerms(request.createdAtMs, today), prompt, ...messages.map((m) => m.text), ...all.flatMap((t) => [t.id, t.title, t.branch, t.outcome])];
    return { request, prompt, at, work, messages, search: terms.join("\n").toLocaleLowerCase() };
  }).sort((a, b) => (b.request.updatedAtMs ?? b.request.createdAtMs ?? 0) - (a.request.updatedAtMs ?? a.request.createdAtMs ?? 0));
}
