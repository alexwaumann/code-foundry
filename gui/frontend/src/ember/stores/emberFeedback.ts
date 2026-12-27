import { create } from "zustand";
import { persist } from "zustand/middleware";
import { getEmberVersionFile, listEmberVersions, type EmberVersionView } from "@/ember/api/emberVersions";
import { ATTACHMENT_MIME_TYPES, stageAttachment } from "@/api/threads";
import { MAX_ATTACHMENTS } from "@/lib/compose";
import {
  currentTarget, feedbackKey, feedbackMessage, imagePaths, validDraft, versionKey,
  type FeedbackBatch, type FeedbackDraft,
} from "@/ember/lib/emberFeedback";
import { imageType } from "@/ember/lib/emberReview";
import { runCommandForResult } from "@/stores/commands";
import { EMBER_ENABLED, useEmberStore } from "./ember";
import { isRecord, persistedRecord, recordOf } from "@/stores/persisted";
import { useSettingsStore } from "@/stores/settings";
import { THREAD_COMMANDS, threadContext } from "@/stores/threadActions";

interface FeedbackState {
  drafts: Record<string, FeedbackDraft>;
  addressed: Record<string, { version: number; updatedAtMs: number }>;
  sending: Record<string, boolean>;
  errors: Record<string, string>;
}

// Sent comments live in Ember's conversation. Only unfinished work and explicit
// reviewer checkmarks live here. Never persist an upload, lock or error.
export const useFeedbackStore = create<FeedbackState>()(
  persist((): FeedbackState => ({ drafts: {}, addressed: {}, sending: {}, errors: {} }), {
    name: "code-foundry.emberFeedback",
    version: 1,
    partialize: ({ drafts, addressed }) => ({ drafts, addressed }),
    merge: (value, state) => {
      const p = persistedRecord(value);
      const drafts: FeedbackState["drafts"] = {};
      for (const d of Object.values(persistedRecord(p.drafts))) if (validDraft(d)) drafts[feedbackKey(d)] = d;
      return { ...state, drafts, addressed: recordOf(p.addressed, (v) =>
        isRecord(v) && typeof v.version === "number" && typeof v.updatedAtMs === "number"
          ? { version: v.version, updatedAtMs: v.updatedAtMs } : undefined) };
    },
  }),
);

/** Checkmarks append the item id and comment number to feedbackKey. Match
 * the complete first JSON field, including its delimiter, in every map. */
export function forgetEmberFeedback(threadId: string): void {
  const prefix = "[" + JSON.stringify(threadId) + ",";
  const { drafts, addressed, sending, errors } = useFeedbackStore.getState();
  if (![drafts, addressed, sending, errors].some((map) => Object.keys(map).some((key) => key.startsWith(prefix)))) return;
  function kept<T>(entries: Record<string, T>) {
    return Object.fromEntries(Object.entries(entries).filter(([key]) => !key.startsWith(prefix)));
  }
  useFeedbackStore.setState({
    drafts: kept(drafts), addressed: kept(addressed), sending: kept(sending), errors: kept(errors),
  });
}

export function setAddressed(key: string, inVersion?: EmberVersionView) {
  const { [key]: _previous, ...addressed } = useFeedbackStore.getState().addressed;
  if (inVersion) addressed[key] = { version: inVersion.version, updatedAtMs: inVersion.updatedAtMs };
  useFeedbackStore.setState({ addressed });
}

export function saveFeedback(d: FeedbackDraft) {
  const key = feedbackKey(d);
  const state = useFeedbackStore.getState();
  if (state.sending[key]) return;
  const { [key]: _previous, ...drafts } = state.drafts;
  if (d.comments.length || d.editor) drafts[key] = d;
  useFeedbackStore.setState({ drafts, errors: { ...state.errors, [key]: "" } });
}

/** Return a queued or dropped review to its exact revision, even after a switch.
 * Keep any more recent work, including a half-written comment. */
export function restoreFeedback(batch: FeedbackBatch) {
  const key = feedbackKey(batch);
  const { drafts } = useFeedbackStore.getState();
  const old = drafts[key];
  const comments = [...(old?.comments ?? []), ...batch.comments];
  const editor = old?.editor;
  const restored = { ...batch, comments, ...(editor && { editor: { ...editor, index: editor.index === old.comments.length ? comments.length : editor.index } }) };
  useFeedbackStore.setState({ drafts: { ...drafts, [key]: restored } });
}

async function stageCapture(batch: FeedbackBatch, path: string) {
  // An archive key only. Never stage by path or ask a worker checkout for bytes.
  const file = await getEmberVersionFile(batch.taskId, batch.version, path);
  const bytes = file.new.bytes;
  const type = imageType(path);
  if (!type || !ATTACHMENT_MIME_TYPES.includes(type) || !bytes || file.error || file.new.truncated) {
    throw new Error("Couldn’t attach the saved screenshot. Check the capture and try again.");
  }
  return stageAttachment(new File([bytes.slice()], path.split("/").at(-1) ?? path, { type }));
}

function checkedTask(d: FeedbackDraft) {
  const { board, error } = useEmberStore.getState();
  const task = currentTarget(board, d);
  if (!task || error || useSettingsStore.getState().snapshot?.values[EMBER_ENABLED] !== "true") {
    throw new Error("Check the current result and request before sending.");
  }
  return task;
}

/** Serialize per receipt across pane unmounts. Re-check after all asynchronous
 * reads, immediately before invoking the same command as a general review. */
export async function sendFeedback(d: FeedbackDraft, action: "changes" | "comment") {
  const key = feedbackKey(d);
  const state = useFeedbackStore.getState();
  if (d !== state.drafts[key] || d.editor || !d.comments.length || state.sending[key]) return;
  useFeedbackStore.setState({ sending: { ...state.sending, [key]: true }, errors: { ...state.errors, [key]: "" } });
  let error = "";
  try {
    checkedTask(d);
    const paths = imagePaths(d.comments);
    if (paths.length > MAX_ATTACHMENTS) throw new Error("Send at most " + String(MAX_ATTACHMENTS) + " screenshots at a time.");
    const attachments = await Promise.all(paths.map((path) => stageCapture(d, path)));
    const [latest] = await listEmberVersions(d.taskId);
    if (!useFeedbackStore.getState().sending[key]) return;
    if (!latest || latest.version !== d.version || versionKey(latest) !== versionKey(d)) throw new Error("The saved result changed. Reopen Preview to check it.");
    const task = checkedTask(d);
    const result = await runCommandForResult(THREAD_COMMANDS.send, {
      thread: d.threadId, ...feedbackMessage(task, d, action), ...(attachments.length && { attachments: attachments.join("\n") }),
    }, { ctx: threadContext(d.threadId), quiet: true });
    if (!result) throw new Error("Feedback wasn’t sent. Try again.");
  } catch (err) {
    error = err instanceof Error && err.message || "Feedback wasn’t sent. Try again.";
  }
  useFeedbackStore.setState((s) => {
    if (!s.sending[key]) return s;
    const { [key]: current, ...drafts } = s.drafts;
    if (current && error) drafts[key] = current;
    else if (current && current !== d) drafts[key] = { ...current, comments: current.comments.slice(d.comments.length) };
    return { drafts, sending: { ...s.sending, [key]: false }, errors: { ...s.errors, [key]: error } };
  });
}
