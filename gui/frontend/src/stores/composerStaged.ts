/**
 * What composer.stage gave a thread's composer: text, a quote and files from a page, a thread or
 * the CLI, never sent. The daemon holds each one (internal/store/composer) until a window takes
 * it (composer.take), and says which threads hold something (UiIntent.StageComposer): when one is
 * staged, and for each such thread as this window's intents stream opens, so after a reload and
 * when the daemon answers again too. A composer of such a thread takes it at once when it is
 * mounted, else when it mounts; a thread that holds nothing costs no call. So a thread that no
 * window shows gets it once one does, and a reload of the window loses nothing: what it took is in
 * its draft, which the window keeps (shell/composerDrafts.ts).
 */
import { useEffect } from "react";
import { takeHeld, type HeldItem } from "@/api/composer";
import { visibleThreadDraftKey } from "./cite";
import { draftLifetime, getDraft, updateDraft, useComposeStore } from "./compose";
import { attachHeld, readHeld } from "./heldFiles";
import { useUiStore } from "./ui";

/** Threads that the daemon said hold something this window has not taken. */
const held = new Set<string>();
/** Thread composers mounted in this window, by thread. */
const mounted = new Map<string, number>();
/** A take under way, by thread, and the threads to take again once it ends (more arrived meanwhile). */
const running = new Map<string, Promise<void>>();
const again = new Set<string>();

/**
 * The daemon says that threadId holds something (UiIntent.StageComposer): a composer of it that
 * this window has takes it now, and one mounted later when it mounts.
 */
export function heldFor(threadId: string): Promise<void> {
  held.add(threadId);
  return takeStaged(threadId);
}

/**
 * Takes what the daemon holds for threadId into its composer's draft, when it said there is some
 * and this window has a composer of the thread mounted. A take under way is not started twice: it
 * takes again once it ends, for what arrived after the daemon answered it. A daemon that cannot be
 * reached keeps what it holds, and says so again when the intents stream opens again.
 */
function takeStaged(threadId: string): Promise<void> {
  if (!mounted.has(threadId) || !held.has(threadId)) return Promise.resolve();
  const busy = running.get(threadId);
  if (busy) {
    again.add(threadId);
    return busy;
  }
  const run = (async () => {
    try {
      do {
        again.delete(threadId);
        held.delete(threadId);
        const items = await takeHeld(threadId).catch(() => {
          held.add(threadId);
          return [] as HeldItem[];
        });
        if (items.length > 0) await putHeld(threadId, items);
      } while (again.has(threadId) && mounted.has(threadId));
    } finally {
      running.delete(threadId);
      again.delete(threadId);
    }
  })();
  running.set(threadId, run);
  return run;
}

/** A composer of threadId is mounted (ThreadComposer): it takes what the daemon said the thread holds. */
export function useStagedTake(threadId: string): void {
  useEffect(() => {
    if (threadId === "") return undefined;
    const unmount = mountComposer(threadId);
    void takeStaged(threadId);
    return unmount;
  }, [threadId]);
}

/** Counts a composer of threadId as mounted in this window, until the function returned is called. */
export function mountComposer(threadId: string): () => void {
  mounted.set(threadId, (mounted.get(threadId) ?? 0) + 1);
  return () => {
    const n = (mounted.get(threadId) ?? 1) - 1;
    if (n > 0) mounted.set(threadId, n);
    else mounted.delete(threadId);
  };
}

/** Forgets what the daemon said is held (tests). */
export function resetHeld(): void {
  held.clear();
}

/** Resolves once the draft is editable (no send under way), or false when the thread's drafts started over. */
async function idle(key: string, current: () => boolean): Promise<boolean> {
  while (current() && getDraft(key).phase !== "idle") {
    await new Promise<void>((resolve) => {
      const stop = useComposeStore.subscribe(() => {
        if (getDraft(key).phase !== "idle") return;
        stop();
        resolve();
      });
    });
  }
  return current();
}

/**
 * Puts what was taken in the draft of the composer that shows the thread: each text on a new
 * line after what the draft holds (an empty draft takes it as it is), each file attached with its
 * staged path (attachHeld). The prompt takes the keyboard when the thread is the window's
 * selection, so a page or a command elsewhere does not take it from where the user is.
 */
async function putHeld(threadId: string, items: readonly HeldItem[]): Promise<void> {
  const key = visibleThreadDraftKey(threadId);
  const current = draftLifetime(key);
  const files = items.flatMap((i) => i.attachments);
  const read = await readHeld(files);
  if (!(await idle(key, current))) return;
  const notices = attachHeld(key, files, read);
  const d = getDraft(key);
  let text = d.text.trimEnd();
  for (const i of items) if (i.text !== "") text = text === "" ? i.text : `${text}\n${i.text}`;
  updateDraft(key, { text, error: null, ...(notices.length > 0 ? { notice: [d.notice, ...notices].filter(Boolean).join(" · ") } : {}) });
  const { selection } = useUiStore.getState();
  if (selection.kind === "thread" && selection.id === threadId) useUiStore.setState((s) => ({ promptFocusSeq: s.promptFocusSeq + 1 }));
}
