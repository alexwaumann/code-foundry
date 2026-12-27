import type { EmberResetResult } from "@/ember/api/emberReset";
import { checkpointKey } from "@/ember/lib/emberVisit";
import { draftThreadId } from "@/lib/threadDraft";
import { keepTimelinePlace } from "@/lib/timelinePlace";
import { forgetThreadDrafts } from "@/shell/composerDrafts";
import { threadTarget } from "@/shell/host";
import { useCiteStore } from "@/stores/cite";
import { emberThreadOf, useEmberStore } from "./ember";
import { forgetEmberFeedback } from "./emberFeedback";
import { forgetEmberNotes } from "./emberNotes";
import { resetFailedNotice } from "@/stores/failedNotice";
import { useNeedsStore } from "@/stores/needs";
import { useRecentFilesStore } from "@/stores/recentFiles";
import { useSubagentViewStore } from "@/stores/subagentView";
import { resetThreadView } from "@/stores/thread";
import { closeThreadFind } from "@/stores/threadFind";
import { useThreadsStore } from "@/stores/threads";

const PREFIX = "code-foundry.ember-reset.v1.";

function storedReset(id: string): string | null {
  try {
    return localStorage.getItem(PREFIX + id);
  } catch {
    return null;
  }
}

// Zustand's persist writes after the in-memory change. A blocked or full
// WebView store must not interrupt cleanup of a committed reset.
function clearPersisted(clear: () => void) {
  try {
    clear();
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
  }
}

function forgetConversation(id: string) {
  function kept<T>(entries: Readonly<Record<string, T>>) {
    return Object.fromEntries(Object.entries(entries).filter(([key]) => draftThreadId(key) !== id));
  }
  useCiteStore.setState((s) => ({
    comments: kept(s.comments), texts: kept(s.texts), editing: kept(s.editing),
    flash: s.flash?.threadId === id ? null : s.flash,
  }));
  forgetThreadDrafts(id);
  closeThreadFind(id);
  resetFailedNotice(id);
  keepTimelinePlace(id, null);
  if (useSubagentViewStore.getState().viewing?.threadId === id) useSubagentViewStore.setState({ viewing: null });
  const needs = useNeedsStore.getState();
  if (needs.popup === id) useNeedsStore.setState({ popup: null, popupRequest: null });
  if (needs.destination?.threadId === id) useNeedsStore.setState({ destination: null });
  resetThreadView(id);
  clearPersisted(() => { forgetEmberFeedback(id); });
  forgetEmberNotes();
  // File tabs, edits and files themselves stay. Just drop the resident's list of recents.
  const { [threadTarget(id)]: recent, ...byKey } = useRecentFilesStore.getState().byKey;
  if (recent) clearPersisted(() => { useRecentFilesStore.setState({ byKey }); });
}

/** Both streams and the command reply can arrive in any order. A window
 * already open at the reset must discard its own in-memory copies, even
 * when another window has already written the shared storage marker. */
function observe(threadId: string, resetId: string, live: boolean, archived?: boolean) {
  if (!threadId || !resetId) return;
  const { reset, board } = useEmberStore.getState();
  if (reset?.threadId === threadId && reset.resetId === resetId) {
    if (archived !== undefined && archived !== reset.archived) useEmberStore.setState({ reset: { ...reset, archived } });
    return;
  }
  const changed = live || storedReset(threadId) !== resetId;
  if (changed) {
    forgetConversation(threadId);
    try {
      localStorage.removeItem(checkpointKey(threadId));
      localStorage.setItem(PREFIX + threadId, resetId);
    } catch {
      // Storage is optional. The in-memory marker still protects new drafts.
    }
  }
  useEmberStore.setState({
    reset: { threadId, resetId, ...(archived !== undefined && { archived }) },
    ...(changed && { focus: null, lastCelebration: null }),
    ...(board?.status.threadId === threadId && board.resetId !== resetId && { board: null }),
  });
}

/** Called only after the daemon commits a reset. */
export function applyEmberReset({ threadId, resetId, archived }: EmberResetResult): void {
  observe(threadId, resetId, true, archived);
}

/** Follow the existing board stream, including a reset done while this
 * profile was closed. A hidden window may have no board holder at all. */
export function startEmberResetSync(): () => void {
  const { board } = useEmberStore.getState();
  if (board?.resetId) observe(board.status.threadId, board.resetId, false);
  const stop = useEmberStore.subscribe((now, before) => {
    const next = now.board;
    if (!next?.resetId || next === before.board) return;
    const id = next.status.threadId;
    observe(id, next.resetId, before.board?.status.threadId === id);
  });
  function onStorage(event: StorageEvent) {
    const id = emberThreadOf(useThreadsStore.getState());
    if (id && event.key === PREFIX + id && event.newValue && event.newValue === storedReset(id)) {
      observe(id, event.newValue, true);
    }
  }
  window.addEventListener("storage", onStorage);
  return () => {
    stop();
    window.removeEventListener("storage", onStorage);
  };
}
