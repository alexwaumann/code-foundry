/**
 * Thread actions behind buttons, menus, inline edits and the follow-up composer. Each one
 * is a registry command invoked with an explicit thread context, so the palette,
 * keybindings, CLI, and these buttons all reach the same code in the daemon.
 *
 * The follow-up composer and controls (docs/notes/rendered-threads-2-gui.md).
 * Every action is a thread.* registry command invoked with the thread's context, like
 * the new-thread composer's thread.new: thread.send (ThreadService.Send),
 * thread.interrupt, thread.respond, thread.set-model, thread.set-mode and thread.set-effort. The draft lives in the compose
 * store under `thread:<id>` (its text with the composer's tags as tokens, its images), so
 * switching threads keeps what was typed.
 */
import { notify } from "@/lib/notify";
import { isFailedPrecondition, isNotFound } from "@/api/errors";
import { errorMessage, sendErrorMessage } from "@/api/stream";
import { notStagedNotice, type ComposePermission } from "@/lib/compose";
import type { PermissionDecision } from "@/lib/threadRequest";
import { citationIds, prepareCitations, projectPrompt } from "@/lib/prompt";
import { newCitationId, splitCiteLinks } from "@/lib/citation";
import { appendToDraft, draftOfSent, sentAttachmentNames, type SentMessage } from "@/lib/failedPrompt";
import { sentComposerText } from "@/lib/userMessage";
import { sentDraftKey, threadDraftKey, type EmberFocusTarget } from "@/lib/threadDraft";
import { readAttachmentFile } from "./attachments";
import { invokeConfirmed, refreshCommands, runCommand, runCommandForResult, useCommandsStore, type CommandSource } from "./commands";
import { addStagedAttachments, clearDraft, draftLifetime, findCitation, getDraft, isDraftEmpty, NOTHING_TO_SEND, putCitation, refusedAttachments, stageForSend, updateDraft, useComposeStore } from "./compose";
import { getUiContext } from "./context";
import { holdFailedNotice } from "./failedNotice";
import { focusCiteTarget } from "./cite";
import { releaseEdit } from "./citeComment";
import { getQuotedRequest } from "./ember";
import { setAnswering } from "./thread";

export const THREAD_COMMANDS = {
  create: "thread.new",
  newLike: "thread.new-like",
  setWorkspace: "thread.workspace",
  rename: "thread.rename",
  regenerateName: "thread.regenerate-name",
  remove: "thread.remove",
  fork: "thread.fork",
  pin: "thread.pin",
  archive: "thread.archive",
  snooze: "thread.snooze",
  clearSnoozeEnded: "thread.snooze.clear",
  markUnread: "thread.unread",
  runIn: "thread.run-in",
  send: "thread.send",
  compact: "thread.compact",
  interrupt: "thread.interrupt",
  cancelMessage: "thread.message.cancel",
  resendMessage: "thread.message.resend",
  setModel: "thread.set-model",
  setMode: "thread.set-mode",
  respond: "thread.respond",
  setEffort: "thread.set-effort",
  stopShell: "thread.shell.stop",
} as const;

/** The context of a thread (its worktree and workspace too), whether or not it is selected. */
export function threadContext(id: string) {
  return getUiContext({ kind: "thread", id });
}

/** The arg thread.rename takes the new name in: its first required string arg, else "name". */
export function renameArgName(): string {
  const spec = useCommandsStore.getState().commands.find((c) => c.name === THREAD_COMMANDS.rename);
  return spec?.args.find((a) => a.required && a.type === "string")?.name ?? "name";
}

/** thread.rename, from the sidebar row's name editor: the new name is the result, so no success toast. */
export function renameThread(id: string, name: string): Promise<boolean> {
  return runCommand(THREAD_COMMANDS.rename, { [renameArgName()]: name }, threadContext(id), { inView: true });
}

/**
 * thread.regenerate-name: the utility model titles the thread by its overall task,
 * replacing its name. The daemon answers once the model did; meanwhile the thread's
 * `naming` flag shows the name muted. A failure keeps the name and toasts.
 */
export function regenerateThreadName(id: string, source: CommandSource = {}): Promise<boolean> {
  return runCommand(THREAD_COMMANDS.regenerateName, { id }, threadContext(id), source);
}

export function removeThread(id: string, source: CommandSource = {}): Promise<boolean> {
  return runCommand(THREAD_COMMANDS.remove, {}, threadContext(id), source);
}

export function forkThread(id: string, source: CommandSource = {}): Promise<boolean> {
  return runCommand(THREAD_COMMANDS.fork, {}, threadContext(id), source);
}

/**
 * thread.fork with `at`: a fork whose conversation ends with one finished turn (its turn end's
 * item id; a turn gutter's Fork from here). The daemon decides whether that turn can be forked
 * from and refuses with why (a /clear or a compaction after it); runCommand toasts the refusal.
 * Like a whole-thread fork, the daemon selects the new thread.
 */
export function forkThreadAt(id: string, at: string, source: CommandSource = {}): Promise<boolean> {
  return runCommand(THREAD_COMMANDS.fork, { at }, threadContext(id), source);
}

/** thread.pin with an explicit value (the menu knows the current pin). */
export function pinThread(id: string, pinned: boolean, source: CommandSource = {}): Promise<boolean> {
  return runCommand(THREAD_COMMANDS.pin, { pinned: String(pinned) }, threadContext(id), source);
}

/**
 * thread.archive with an explicit value. Archiving stops Claude, removes the thread's
 * shells and unpins it; the daemon asks for confirmation (runCommand opens the dialog) only
 * while Claude is working, waiting on an answer or running background work. Unarchiving
 * never asks; a message starts Claude again.
 */
export function archiveThread(id: string, archived: boolean, source: CommandSource = {}): Promise<boolean> {
  return runCommand(THREAD_COMMANDS.archive, { archived: String(archived) }, threadContext(id), source);
}

/**
 * thread.snooze until an absolute time (epoch ms, sent as RFC 3339; the caller computes
 * presets such as "tomorrow 9 AM" itself), or null to unsnooze. Snoozing only hides the
 * thread: it is unarchived and its tabs close, while Claude, its terminals and its pin stay
 * as they are, so nothing ever asks for confirmation (docs/notes/snooze-without-teardown.md);
 * the daemon refuses a time that is not in the future. Unsnoozing puts its tabs back.
 */
export function snoozeThread(id: string, untilMs: number | null, source: CommandSource = {}): Promise<boolean> {
  const args: Record<string, string> = untilMs === null ? { clear: "true" } : { until: new Date(untilMs).toISOString() };
  return runCommand(THREAD_COMMANDS.snooze, args, threadContext(id), source);
}

/**
 * thread.snooze.clear: a woken thread's "snooze ended" becomes idle at its prompt, where
 * it is (the sidebar row's and the dock strip's Clear). No toast: the row and the strip
 * changing say it.
 */
export function clearSnoozeEnded(id: string, source: CommandSource = {}): Promise<boolean> {
  return runCommand(THREAD_COMMANDS.clearSnoozeEnded, {}, threadContext(id), source);
}

/**
 * thread.unread ("Mark as unread"): an idle thread goes back to Done, as after a turn the user
 * has not seen, until they open or focus it again (docs/notes/thread-mark-unread.md).
 */
export function markThreadUnread(id: string, source: CommandSource = {}): Promise<boolean> {
  return runCommand(THREAD_COMMANDS.markUnread, {}, threadContext(id), source);
}

/**
 * thread.snooze with save: a snooze with no wake time. Everything else is as snoozeThread
 * (no confirmation; snoozeThread(id, null) ends it).
 */
export function saveThreadForLater(id: string, source: CommandSource = {}): Promise<boolean> {
  return runCommand(THREAD_COMMANDS.snooze, { save: "true" }, threadContext(id), source);
}

/** thread.run-in ("Run in…"): moves a workspace thread to the member in projectId. */
export function runThreadIn(id: string, projectId: string, source: CommandSource = {}): Promise<boolean> {
  return runCommand(THREAD_COMMANDS.runIn, { project: projectId }, threadContext(id), source);
}

/** The compose store key of a thread's follow-up draft (lib/threadDraft.ts). */
export { threadDraftKey };

/**
 * Sends the thread's draft: stages its attachments, projects the prompt exactly like the
 * new-thread composer (attachment chips become `[Image: <name>; ref=<path>]` or
 * `[PDF: <name>; ref=<path>]`, skills `/name`,
 * citations their `cf-cite://v1/…` link, files `@cf-file://…`, which the daemon resolves and stores as sent), then thread.send
 * with the staged paths and the composer's text (lib/userMessage sentComposerText) that
 * the message's bubble draws its tags from. On success the draft is cleared; on failure it stays with the
 * error. Allowed while Claude works: Claude picks the message up mid-turn (a steer), and
 * the timeline shows it inside the running turn (lib/threadTimeline).
 */
export async function sendThreadDraft(threadId: string, emberFocus?: EmberFocusTarget): Promise<boolean> {
  if (emberFocus && emberFocus.threadId !== threadId) return false;
  const key = threadDraftKey(threadId, emberFocus);
  const current = draftLifetime(key);
  const d = getDraft(key);
  if (d.phase !== "idle" || isDraftEmpty(d)) return false;
  const pending = d.attachments.filter((a) => a.stagedPath === null || a.file === null);
  updateDraft(key, { phase: pending.length > 0 ? "attaching" : "starting", error: null, notice: null });
  // The composer's failed-prompt notice goes with any message sent (back if this fails).
  const release = holdFailedNotice(threadId);
  try {
    const ready = await stageForSend(key);
    if (!current()) return false;
    if (!ready) {
      release();
      updateDraft(key, { phase: "idle" });
      return false;
    }
    updateDraft(key, { phase: "starting" });
    const cur = getDraft(key);
    const staged = new Map(cur.attachments.map((a) => [a.id, a]));
    const sent = cur.attachments.filter((a) => a.stagedPath !== null);
    const attachments = sent.map((a) => a.stagedPath ?? "");
    const cite = prepareCitations(cur.text, (id) => findCitation(key, id), attachments);
    const text = projectPrompt(
      cur.text,
      (id) => {
        const a = staged.get(id);
        return a?.stagedPath ? { name: a.name, ref: a.stagedPath, kind: a.kind } : undefined;
      },
      cite,
    ).trim();
    if (!text && attachments.length === 0) throw new Error(NOTHING_TO_SEND);
    const args: Record<string, string> = { id: threadId, text };
    if (attachments.length > 0) args.attachments = attachments.join(",");
    // The composer's own text, so the message's bubble draws the same tags (only when it
    // has any: without tags it is the text itself).
    const composer = sentComposerText(cur.text, (id) => sent.findIndex((a) => a.id === id), cite).trim();
    if (emberFocus) {
      // Keep routing out of the bubble, including when only attachment tiles remain.
      args.text = `Continue request [${emberFocus.id}]\n[Focus]\n${text}`;
      args["composer-text"] = composer || `Re · ${emberFocus.title}`;
    } else {
      // A quoted task or request of Ember's carries its request, so the message joins it
      // (the daemon's request book reads the marker); the bubble shows only the composer.
      const quoted = getQuotedRequest(threadId, citationIds(cur.text).flatMap((id) => findCitation(key, id) ?? []));
      if (quoted) {
        args.text = `Continue request [${quoted}]\n${text}`;
        args["composer-text"] = composer || text;
      } else if (composer && composer !== text) args["composer-text"] = composer;
    }
    const res = await invokeConfirmed(THREAD_COMMANDS.send, args, threadContext(threadId));
    if (!current()) return false;
    if (!res) {
      release();
      updateDraft(key, { phase: "idle" });
      return false;
    }
    clearDraft(key);
    // A chip's comment open for editing went with the draft: the popover keeps its text.
    releaseEdit(key);
    return true;
  } catch (err) {
    if (!current()) return false;
    release();
    const stale = refusedAttachments(key, err);
    updateDraft(key, { phase: "idle", error: stale === null ? sendErrorMessage(err) : stale || null });
    return false;
  } finally {
    void refreshCommands();
  }
}

/**
 * Sends a message again exactly as it went out (the composer notice's Send again after a
 * failed turn; docs/notes/composer-failed-notice.md): its text, its staged attachments
 * and its composer text, through thread.send like any message, so a stopped thread
 * starts. The draft is left alone; a failure is its error line.
 */
export async function resendThreadMessage(threadId: string, m: SentMessage, draftKey = threadDraftKey(threadId)): Promise<boolean> {
  const current = draftLifetime(draftKey);
  const args: Record<string, string> = { id: threadId, text: m.text };
  if (m.attachments.length > 0) args.attachments = m.attachments.join(",");
  if (m.composerText && m.composerText !== m.text) args["composer-text"] = m.composerText;
  const release = holdFailedNotice(threadId);
  try {
    const res = await invokeConfirmed(THREAD_COMMANDS.send, args, threadContext(threadId));
    if (!current()) return false;
    if (!res) release();
    return res !== null;
  } catch (err) {
    if (!current()) return false;
    release();
    updateDraft(draftKey, { error: sendErrorMessage(err) });
    return false;
  } finally {
    void refreshCommands();
  }
}

/**
 * Puts a sent message back in the thread's draft (the composer notice's Edit): its tags
 * as they were (lib/failedPrompt draftOfSent), its attachments read back from the daemon
 * and attached again with their staged paths, after a blank line when the draft has text
 * already. An attachment the daemon no longer has is left out, with a notice. Resolves
 * false when a send began meanwhile (the draft is not editable then).
 */
export function editThreadMessage(threadId: string, m: SentMessage, draftKey = threadDraftKey(threadId)): Promise<boolean> {
  return restoreMessage(draftKey, m, "edit");
}

/** After Cancel the bubble is gone. Keep the payload and any loaded files here until a
 * concurrent send clears its draft or leaves it editable with an error. Recheck on every
 * wake in case another send started. From the idle check through the append is synchronous. */
async function restoreMessage(key: string, m: SentMessage, from: "edit" | "cancel", current = draftLifetime(key)): Promise<boolean> {
  const names = sentAttachmentNames(m);
  const files = await Promise.all(
    m.attachments.map(async (stagedPath, i) => {
      const read = readAttachmentFile(stagedPath);
      // null means permanently gone. A temporary failure can be retried after Cancel.
      const blob = await (from === "cancel" ? read : read.catch(() => null));
      return blob ? { file: new File([blob], names[i] ?? "attachment", { type: blob.type }), stagedPath, index: i } : null;
    }),
  );
  while (current() && getDraft(key).phase !== "idle") {
    if (from === "edit") return false;
    await new Promise<void>((resolve) => {
      const stop = useComposeStore.subscribe(() => {
        if (getDraft(key).phase !== "idle") return;
        stop();
        resolve();
      });
    });
  }
  if (!current()) return false;
  // The crop belongs to the citation. Do not also restore a loose image
  // that could still be sent after the user removes the chip.
  const crops = new Set(splitCiteLinks(m.composerText || m.text).flatMap(p =>
    p.kind === "cite" && p.cite.region?.image !== undefined ? [p.cite.region.image] : []));
  const kept = files.flatMap((f) => (f && !crops.has(f.index) ? [f] : []));
  const added = addStagedAttachments(key, kept);
  const idByIndex = new Map(kept.map((f, j) => [f.index, added[j]?.id ?? ""]));
  const draft = draftOfSent(m, (i) => idByIndex.get(i), newCitationId);
  for (const c of draft.citations) putCitation(key, c);
  const missing = names.filter((_, i) => !files[i]);
  const cur = getDraft(key);
  updateDraft(key, {
    text: appendToDraft(cur.text, draft.text),
    error: from === "cancel" ? cur.error : null,
    notice: missing.length > 0 ? notStagedNotice(missing) : cur.notice,
  });
  return true;
}

/** Retry only the local restore, never the already accepted cancellation. */
async function restoreCancelled(key: string, m: SentMessage, current: () => boolean): Promise<boolean> {
  try {
    if (!(await restoreMessage(key, m, "cancel", current))) return false;
  } catch (err) {
    if (!current()) return false;
    let retried = false;
    notify({
      level: "error",
      title: "Couldn’t restore the cancelled message",
      description: errorMessage(err),
      sticky: true,
      action: {
        label: "Retry",
        onClick: () => {
          if (retried || !current()) return;
          retried = true;
          void restoreCancelled(key, m, current);
        },
      },
    });
    return false;
  }
  requestAnimationFrame(() => {
    focusCiteTarget(key);
  });
  return true;
}

/** Messages a Cancel or Re-send is on its way for: a second press sends nothing. */
const takingBack = new Set<string>();

/** Whether a Cancel or Re-send of the message is on its way (the bubble disables its controls). */
export function isTakingBack(itemId: string): boolean {
  return takingBack.has(itemId);
}

/** True for the daemon's "Claude read it first" refusal of a Cancel (internal/store/thread cancel.go). */
function alreadyRead(err: unknown): boolean {
  return isFailedPrecondition(err) && err instanceof Error && err.message.includes("already read by Claude");
}

/**
 * Takes back the user's own message Claude has not read (thread.message.cancel,
 * docs/notes/cancel-queued-messages.md): queued, it leaves Claude's queue; not sent, it just
 * goes. The daemon drops it from the timeline, and its text, tags and attachments come back
 * into the composer the way the failed-prompt notice's Edit puts a message back
 * (editThreadMessage: after a blank line when there is a draft), focused. Claude read it
 * first: nothing changes but a quiet notice (the bubble turns into the read steer by itself).
 */
export async function cancelThreadMessage(threadId: string, itemId: string, m: SentMessage, restore?: () => void): Promise<boolean> {
  if (takingBack.has(itemId)) return false;
  const key = sentDraftKey(threadId, m);
  const current = draftLifetime(key);
  takingBack.add(itemId);
  try {
    const failure = { read: false };
    const res = await runCommandForResult(THREAD_COMMANDS.cancelMessage, { id: threadId, message: itemId }, { ctx: threadContext(threadId), quiet: true, expected: (err) => (failure.read = alreadyRead(err)) });
    if (!current()) return false;
    if (res === null) {
      if (failure.read) notify({ level: "info", title: "Claude already read your message", id: `read:${itemId}` });
      return false;
    }
    if (restore) {
      restore();
      return true;
    }
    return await restoreCancelled(key, m, current);
  } finally {
    takingBack.delete(itemId);
  }
}

/** A resend result's gone attachments (ResendThreadMessageResponse.gone_attachments); none when it does not say. */
export function goneAttachmentsOf(resultJson: string): string[] {
  try {
    const r = JSON.parse(resultJson || "{}") as { goneAttachments?: unknown };
    return Array.isArray(r.goneAttachments) ? r.goneAttachments.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/**
 * Sends a not sent message again (thread.message.resend): the same text, tags and
 * attachments as a new message, like a send (a stopped thread starts, a working one queues
 * it), and the old bubble goes. Quiet: the timeline shows it; an attachment no longer staged
 * is said in a notice (the new bubble draws it dashed).
 */
export async function resendNotSentMessage(threadId: string, itemId: string): Promise<boolean> {
  if (takingBack.has(itemId)) return false;
  takingBack.add(itemId);
  try {
    const res = await runCommandForResult(THREAD_COMMANDS.resendMessage, { id: threadId, message: itemId }, { ctx: threadContext(threadId), quiet: true });
    if (res === null) return false;
    const gone = goneAttachmentsOf(res.resultJson);
    if (gone.length > 0) notify({ level: "info", title: `Sent without ${gone.join(", ")}`, description: `No longer staged: attach ${gone.length > 1 ? "them" : "it"} again` });
    return true;
  } finally {
    takingBack.delete(itemId);
  }
}

/**
 * Stops the running turn (thread.interrupt); pending requests are withdrawn, and the user's
 * own queued messages become not sent instead of starting as the next turn
 * (docs/notes/cancel-queued-messages.md). Quiet: the timeline's turn header says
 * "Interrupted"; a failure still toasts.
 */
export async function interruptThread(threadId: string): Promise<boolean> {
  return (await runCommandForResult(THREAD_COMMANDS.interrupt, { id: threadId }, { ctx: threadContext(threadId), quiet: true })) !== null;
}

/** Threads whose thread.compact is on its way: the chip and the card's row share this, so a second press sends nothing. */
const compacting = new Set<string>();

/**
 * Compacts a thread (thread.compact; docs/notes/compact-button.md): the timeline shows it, so
 * only a failure toasts.
 */
export async function compactThread(threadId: string): Promise<boolean> {
  if (compacting.has(threadId)) return false;
  compacting.add(threadId);
  try {
    return (await runCommandForResult(THREAD_COMMANDS.compact, { id: threadId }, { ctx: threadContext(threadId), quiet: true })) !== null;
  } finally {
    compacting.delete(threadId);
  }
}

/**
 * Stops one of the thread's own background shells (thread.shell.stop); its note lands in
 * the timeline. NotFound is no failure: the shell ended just as it was pressed.
 */
export async function stopShell(threadId: string, taskId: string): Promise<boolean> {
  const failure = { gone: false };
  const res = await runCommandForResult(THREAD_COMMANDS.stopShell, { id: threadId, task: taskId }, { ctx: threadContext(threadId), quiet: true, expected: (err) => (failure.gone = isNotFound(err)) });
  return res !== null || failure.gone;
}

/**
 * Answers a pending request (thread.respond): a permission's decision with a deny's
 * reason, or a question's answers (question -> label, lib/threadRequest answersOf; deny
 * skips the questions). The prompt leaves at once and comes back if the answer fails
 * (the failure toasts). A request Claude withdrew meanwhile (NotFound: an interrupt, or
 * its turn ended) stays gone with a plain notice; the timeline row says "withdrawn".
 * Quiet otherwise: the timeline shows the outcome.
 */
export async function respondThread(threadId: string, requestId: string, decision: PermissionDecision, opts: { answers?: Record<string, string>; message?: string } = {}): Promise<boolean> {
  const args: Record<string, string> = { id: threadId, request: requestId, decision };
  if (opts.answers) args.answer = JSON.stringify(opts.answers);
  if (opts.message?.trim()) args.message = opts.message.trim();
  setAnswering(threadId, requestId, true);
  const failure = { withdrawn: false };
  const res = await runCommandForResult(THREAD_COMMANDS.respond, args, {
    ctx: threadContext(threadId),
    quiet: true,
    expected: (err) => (failure.withdrawn = isNotFound(err)),
  });
  if (res !== null) return true;
  if (failure.withdrawn) notify({ level: "info", title: "Claude no longer needs that answer", id: `withdrawn:${requestId}` });
  else setAnswering(threadId, requestId, false);
  return false;
}

/**
 * Changes the effort (thread.set-effort): Claude restarts with it, at once when idle, else
 * after the running turn (Thread.effortPending says so meanwhile).
 */
export async function setThreadEffort(threadId: string, effort: string): Promise<boolean> {
  return (await runCommandForResult(THREAD_COMMANDS.setEffort, { id: threadId, effort }, { ctx: threadContext(threadId), quiet: true })) !== null;
}

/** Switches the model from the next request (thread.set-model). From the composer's picker, which shows it: no success toast. */
export function setThreadModel(threadId: string, model: string): Promise<boolean> {
  return runCommand(THREAD_COMMANDS.setModel, { id: threadId, model }, threadContext(threadId), { inView: true });
}

/** Switches the permission mode (thread.set-mode); Claude's default cannot be chosen live. From the composer's picker, which shows it: no success toast. */
export function setThreadPermission(threadId: string, permission: ComposePermission): Promise<boolean> {
  return runCommand(THREAD_COMMANDS.setMode, { id: threadId, permission }, threadContext(threadId), { inView: true });
}
