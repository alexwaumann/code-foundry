/**
 * The save dialogs of file.write --save-as (internal/savedialog): the window in front is named in
 * a ShowView, shows the Mac's save dialog, and answers with file.picked. The mock's windows are
 * browsers, which have no such dialog and answer so (src/stores/saveDialog.ts).
 */
import { randomBytes } from "node:crypto";
import { userWaitMs } from "../src/api/pageOperations";
import type { MockClients } from "./clients";

/** savedialog.Answer: one of the four. */
export type SaveDialogAnswer = { path: string } | { cancelled: true } | { noDialog: true } | { failed: true };

/** Why a dialog ended without an answer, or was not shown (savedialog's errors). */
export type SaveDialogEnd = "no-window" | "busy" | "gone" | "timeout" | "cancelled";

export class SaveDialogEnded extends Error {
  constructor(readonly why: SaveDialogEnd) {
    super(why);
  }
}

interface Asked {
  window: string;
  answer: (a: SaveDialogAnswer) => void;
  /** The end of the wait. left: the caller stopped waiting, and the window still shows the dialog until the user answers, it goes, or until. */
  until: number;
  left?: true;
}

export class MockSaveDialogs {
  private readonly byId = new Map<string, Asked>();

  constructor(
    private readonly clients: MockClients,
    private readonly waitMs = userWaitMs,
  ) {}

  /** Dialogs.Ask: the window in front shows one (show tells it), and the answer comes back; it ends with the caller, the window or the wait. */
  ask(show: (id: string, window: string) => void, signal?: AbortSignal): Promise<SaveDialogAnswer> {
    const window = this.clients.front()[0];
    if (window === undefined) return Promise.reject(new SaveDialogEnded("no-window"));
    const now = Date.now();
    for (const [id, a] of this.byId) if (a.left && now > a.until) this.byId.delete(id);
    if ([...this.byId.values()].some((a) => a.window === window)) return Promise.reject(new SaveDialogEnded("busy"));
    const id = randomBytes(16).toString("hex");
    const watching = new AbortController();
    return new Promise<SaveDialogAnswer>((resolve, reject) => {
      const end = (fn: () => void) => {
        if (!this.byId.has(id)) return;
        this.byId.delete(id);
        clearTimeout(timer);
        watching.abort();
        signal?.removeEventListener("abort", left);
        fn();
      };
      const timer = setTimeout(() => {
        end(() => {
          reject(new SaveDialogEnded("timeout"));
        });
      }, this.waitMs);
      // The window still shows the dialog: it is busy until the user answers, which writes nothing.
      const left = () => {
        const asked = this.byId.get(id);
        if (!asked) return;
        asked.left = true;
        clearTimeout(timer);
        watching.abort();
        reject(new SaveDialogEnded("cancelled"));
      };
      signal?.addEventListener("abort", left, { once: true });
      this.byId.set(id, {
        window,
        until: now + this.waitMs,
        answer: (a) => {
          end(() => {
            resolve(a);
          });
        },
      });
      // Dialogs.Prune: a window that goes ends its dialog.
      void (async () => {
        try {
          const changes = this.clients.changes.subscribe(watching.signal);
          while (!(await changes.next()).done) {
            if (!this.clients.front().includes(window)) {
              end(() => {
                reject(new SaveDialogEnded("gone"));
              });
            }
          }
        } catch {
          // Its watch ended with the dialog.
        }
      })();
      show(id, window);
    });
  }

  /** Dialogs.Answered: false when no dialog of window's waits for id. */
  answered(id: string, window: string, a: SaveDialogAnswer): boolean {
    const asked = this.byId.get(id);
    if (asked?.window !== window) return false;
    if (asked.left) {
      this.byId.delete(id);
      return false;
    }
    asked.answer(a);
    return true;
  }
}
