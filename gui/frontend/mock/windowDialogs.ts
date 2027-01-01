/**
 * The dialogs that a window shows for the daemon (internal/windowdialog): the window in front is
 * named in a ShowView, shows the dialog, and answers by its own call. The save dialog of
 * file.write --save-as answers with file.picked (the mock's windows are browsers, which have no
 * such dialog and answer so: src/stores/saveDialog.ts); an action's dialog that a call with ask
 * opens answers with dialog.answered or the action's own run (appDialogs.ts). Each kind has its
 * own MockWindowDialogs.
 */
import { randomBytes } from "node:crypto";
import type { MockClients } from "./clients";

/** The save dialog's windowdialog.Answer: one of the four. */
export type SaveDialogAnswer = { path: string } | { cancelled: true } | { noDialog: true } | { failed: true };

/** Why a dialog ended without an answer, or was not shown (windowdialog's errors). */
export type WindowDialogEnd = "no-window" | "busy" | "gone" | "running" | "cancelled";

export class WindowDialogEnded extends Error {
  constructor(readonly why: WindowDialogEnd) {
    super(why);
  }
}

interface Asked<A> {
  window: string;
  /** What the dialog is for, as its caller named it (AskFor): the command whose dialog it is. */
  of: string;
  answer: (a: A) => void;
  /** left: the caller stopped waiting, and the window still shows the dialog until the user answers or it goes. */
  left?: true;
  /** The work that the user asked for in the dialog runs (Started), and how long its caller waits for it. */
  started?: boolean;
  work: number;
  /** Starts or stops the time of that work. */
  time: (on: boolean) => void;
}

export class MockWindowDialogs<A> {
  private readonly byId = new Map<string, Asked<A>>();

  constructor(private readonly clients: MockClients) {}

  /**
   * Dialogs.AskFor: the window in front shows one (show tells it), and the answer comes back, however
   * long the user takes; it ends with the caller or the window. Once the user started its work, the
   * caller waits for it `workMs` (0: as long as it takes), and then hears that it runs on. When the
   * caller goes, the window still shows it.
   */
  ask(show: (id: string, window: string) => void, signal?: AbortSignal, of = "", workMs = 0, inWindow = ""): Promise<A> {
    // Dialogs.AskIn: the window named, if it is open.
    const window = inWindow ? this.clients.front().find((w) => w === inWindow) : this.clients.front()[0];
    if (window === undefined) return Promise.reject(new WindowDialogEnded("no-window"));
    if ([...this.byId.values()].some((a) => a.window === window)) return Promise.reject(new WindowDialogEnded("busy"));
    const id = randomBytes(16).toString("hex");
    const watching = new AbortController();
    return new Promise<A>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const end = (fn: () => void) => {
        if (!this.byId.has(id)) return;
        this.byId.delete(id);
        clearTimeout(timer);
        watching.abort();
        signal?.removeEventListener("abort", left);
        fn();
      };
      // The window still shows the dialog: it is busy until the user answers, which writes nothing.
      const leave = () => {
        const asked = this.byId.get(id);
        if (!asked) return;
        asked.left = true;
        clearTimeout(timer);
        watching.abort();
        signal?.removeEventListener("abort", left);
      };
      const left = () => {
        if (!this.byId.has(id)) return;
        leave();
        reject(new WindowDialogEnded("cancelled"));
      };
      signal?.addEventListener("abort", left, { once: true });
      this.byId.set(id, {
        window,
        of,
        work: workMs,
        time: (on) => {
          clearTimeout(timer);
          if (!on || workMs <= 0 || this.byId.get(id)?.left) return;
          timer = setTimeout(() => {
            leave();
            reject(new WindowDialogEnded("running"));
          }, workMs);
        },
        answer: (a) => {
          end(() => {
            resolve(a);
          });
        },
      });
      // Dialogs.Prune: a window that goes and does not come back within the grace ends its dialog.
      void (async () => {
        try {
          const changes = this.clients.changes.subscribe(watching.signal);
          while (!(await changes.next()).done) {
            if (!this.clients.kept().includes(window)) {
              end(() => {
                reject(new WindowDialogEnded("gone"));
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
  answered(id: string, window: string, a: A): boolean {
    const asked = this.byId.get(id);
    if (asked?.window !== window) return false;
    if (asked.left) {
      this.byId.delete(id);
      return false;
    }
    asked.answer(a);
    return true;
  }

  /** Dialogs.Of: what the dialog id is for and the window that shows it, or undefined once it ended or was never asked. */
  of(id: string): { of: string; window: string } | undefined {
    const asked = this.byId.get(id);
    return asked && { of: asked.of, window: asked.window };
  }

  /** Dialogs.Started: the work that the user asked for in the dialog runs now, or no longer. False for no such dialog. */
  started(id: string, window: string, on: boolean): boolean {
    const asked = this.byId.get(id);
    if (asked?.window !== window) return false;
    asked.started = on;
    asked.time(on);
    return true;
  }

  /** Dialogs.Close: ends the dialog for a caller that went, unless the user started its work there. */
  close(id: string): boolean {
    const asked = this.byId.get(id);
    if (!asked || asked.started) return false;
    this.byId.delete(id);
    return true;
  }
}
