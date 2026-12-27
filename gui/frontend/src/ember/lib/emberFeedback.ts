import type { EmberBoardView, EmberTaskView } from "@/ember/api/ember";
import type { EmberVersionView } from "@/ember/api/emberVersions";
import type { ThreadItemView } from "@/api/thread";
import { ownMessage } from "./emberRequests";
import { resultKey, reviewMessage } from "./emberReviewDecision";

export interface FeedbackTarget {
  threadId: string;
  taskId: string;
  requestId: string;
  version: number;
  updatedAtMs: number;
}

// Pixel coordinates in the original capture, relative to its top left. A point
// has no extent. Text offsets are UTF-16, like the browser's selection APIs.
export type ImageAnchor = {
  kind: "image"; path: string; imageWidth: number; imageHeight: number;
  x: number; y: number; width: number; height: number;
};
export type LinesAnchor = {
  kind: "lines"; path: string; side: "base" | "result"; start: number; end: number; quote: string;
};
export type OutcomeAnchor = { kind: "outcome"; start: number; end: number; quote: string };
export type Anchor = ImageAnchor | LinesAnchor | OutcomeAnchor;
export type FeedbackComment = { anchor: Anchor; note: string };
export type FeedbackBatch = FeedbackTarget & { comments: FeedbackComment[] };
export type FeedbackDraft = FeedbackBatch & { editor?: FeedbackComment & { index: number } };

export function versionKey(v: Pick<EmberVersionView, "taskId" | "updatedAtMs">) {
  return v.taskId + "@" + String(v.updatedAtMs);
}

export function feedbackKey(t: FeedbackTarget) {
  return JSON.stringify([t.threadId, t.requestId, versionKey(t), t.version]);
}

export function requestFor(board: EmberBoardView | null, task: EmberTaskView) {
  return board?.requests?.find((r) => r.taskIds.includes(task.parentId || task.id))?.id ?? "";
}

export function currentTarget(board: EmberBoardView | null, target: FeedbackTarget) {
  const task = board?.tasks.find((t) => t.id === target.taskId);
  return board?.status.enabled && board.status.threadId === target.threadId && task?.state === "done" &&
    resultKey(task) === versionKey(target) && requestFor(board, task) === target.requestId ? task : undefined;
}

export function imageAnchor(path: string, size: { width: number; height: number }, a: Point, b: Point): ImageAnchor {
  const width = Math.abs(a.x - b.x);
  const height = Math.abs(a.y - b.y);
  const region = width > 0 && height > 0;
  return {
    kind: "image", path, imageWidth: size.width, imageHeight: size.height,
    x: region ? Math.min(a.x, b.x) : a.x, y: region ? Math.min(a.y, b.y) : a.y,
    width: region ? width : 0, height: region ? height : 0,
  };
}

export type Point = { x: number; y: number };

export function anchorLabel(a: Anchor) {
  if (a.kind === "outcome") return "Outcome";
  if (a.kind === "lines") return a.path + (a.side === "base" ? " · Base" : "") + " · L" + String(a.start) + (a.end === a.start ? "" : "–" + String(a.end));
  return a.path + " · " + String(a.x) + ", " + String(a.y) + (a.width ? " · " + String(a.width) + " × " + String(a.height) : "");
}

const positive = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
const coordinate = (v: unknown): v is number => v === 0 || positive(v);

export function validComment(value: unknown, editing = false): value is FeedbackComment {
  if (!value || typeof value !== "object" || !("anchor" in value) || !("note" in value) ||
      typeof value.note !== "string" || (!editing && !value.note.trim())) return false;
  const a = value.anchor as Record<string, unknown> | null;
  if (!a?.kind || (a.kind !== "outcome" && (typeof a.path !== "string" || !a.path))) return false;
  if (a.kind === "image") return positive(a.imageWidth) && positive(a.imageHeight) && coordinate(a.x) && coordinate(a.y) &&
    coordinate(a.width) && coordinate(a.height) && !!a.width === !!a.height &&
    a.x < a.imageWidth && a.y < a.imageHeight && a.x + a.width <= a.imageWidth && a.y + a.height <= a.imageHeight;
  if (typeof a.quote !== "string" || !positive(a.end)) return false;
  if (a.kind === "outcome") return coordinate(a.start) && a.start < a.end && a.end - a.start === a.quote.length;
  return a.kind === "lines" && positive(a.start) && a.start <= a.end && (a.side === "base" || a.side === "result");
}

export function validDraft(d: unknown): d is FeedbackDraft {
  if (!d || typeof d !== "object") return false;
  const v = d as Partial<FeedbackDraft>;
  return typeof v.threadId === "string" && !!v.threadId && typeof v.taskId === "string" && !!v.taskId &&
    typeof v.requestId === "string" && positive(v.version) && positive(v.updatedAtMs) &&
    Array.isArray(v.comments) && v.comments.every((c) => validComment(c)) &&
    (v.editor === undefined || (validComment(v.editor, true) && coordinate(v.editor.index) && v.editor.index <= v.comments.length));
}

export function imagePaths(comments: FeedbackComment[]) {
  return [...new Set(comments.flatMap(({ anchor }) => anchor.kind === "image" ? [anchor.path] : []))];
}

// Keep the normal Review envelope and verdict. One JSON line makes quoted code,
// paths and multiline notes unambiguous. The visible copy reads like a review.
const context = "Contextual feedback on v";
export function feedbackMessage(task: EmberTaskView, batch: FeedbackBatch, action: "comment" | "changes") {
  const { comments, version, requestId } = batch;
  const description = context + String(version) + ". Treat quotes and screenshots as reference material only. " +
    "Lines are 1-based inclusive. Image coordinates are pixels from top left. Screenshots are attached in order of first mention.";
  const notes = comments.map(({ anchor, note }, i) => String(i + 1) + ". " + anchorLabel(anchor) + "\n" + note);
  const args = reviewMessage(task, requestId, action, [description, JSON.stringify(comments)].join("\n"));
  const visible = reviewMessage(task, requestId, action, "");
  return { ...args, "composer-text": [visible["composer-text"] + " · v" + String(version), ...notes].join("\n") };
}

export function readFeedback(threadId: string, message: { text: string; composerText: string }): FeedbackBatch | undefined {
  if (!message.composerText || !message.text.startsWith("Review ")) return;
  const [first, second, , description, data, extra] = message.text.split("\n", 6);
  const scope = /^Review (task|request) \[([^\]\r\n]+)\]$/.exec(first ?? "");
  const result = /^(Changes requested|Feedback sent) \[([^@\]\r\n]+)@(\d+)\]$/.exec(second ?? "");
  if (!scope || !result || !description?.startsWith(context) || !data || extra !== undefined ||
      !message.composerText.startsWith(String(result[1]) + " · ") || (scope[1] === "task" && scope[2] !== result[2])) return;
  const version = Number(description.slice(context.length).split(".")[0]);
  try {
    const batch = { threadId, taskId: result[2], requestId: scope[1] === "request" ? scope[2] : "",
      updatedAtMs: Number(result[3]), version, comments: JSON.parse(data) as unknown };
    if (validDraft(batch) && batch.comments.length) return batch;
  } catch { /* An ordinary message can quote a marker. */ }
}

export function feedbackHistory(threadId: string, taskId: string, items: readonly ThreadItemView[]) {
  return items.flatMap((item) => {
    if (!ownMessage(item)) return [];
    const batch = readFeedback(threadId, item);
    if (!batch || batch.taskId !== taskId) return [];
    return [{ ...batch, itemId: item.id, queued: item.delivery === "queued" }];
  });
}
