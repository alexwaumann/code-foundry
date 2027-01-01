/**
 * How a dialog ends, for every host and use: the app's own, a question, a plugin page's. One
 * vocabulary of reasons, in `onOpenChange(false, reason)`, `onBeforeClose(reason)` and a result.
 */

/**
 * Why a dialog closed without an answer: its row's Cancel (`cancel`); its × or a DialogClose elsewhere
 * (`close`); the user's Escape or a press outside; the one it belongs to went (`owner-gone`: its page
 * left the screen, its tab closed); or who opened it took it back (`aborted`). The same six words as the
 * reason of a question's answer (dialog.show).
 */
export type DialogCancelReason = "cancel" | "close" | "escape" | "outside" | "owner-gone" | "aborted";

/** The reasons the user gives. The others are not theirs, and no `onBeforeClose` is asked about them. */
export function userReason(reason: DialogCancelReason): boolean {
  return reason !== "owner-gone" && reason !== "aborted";
}

/** What a dialog gave: its answer, or why there is none. Settled exactly once. */
export type DialogResult<T> = { status: "resolved"; data: T } | { status: "cancelled"; reason: DialogCancelReason };

/**
 * What kept a dialog from asking at all, which is never the user's answer: no window to show it in,
 * another of it open, refused by the app, no answer from its page, or arguments it cannot show.
 */
export type DialogErrorCode = "no-window" | "busy" | "refused" | "hung" | "invalid";

export class DialogError extends Error {
  readonly code: DialogErrorCode;
  constructor(code: DialogErrorCode, message: string) {
    super(message);
    this.name = "DialogError";
    this.code = code;
  }
}

/** A result that settles once, whatever comes first: an answer, a cancel, or an error. */
export interface DialogSettler<T> {
  readonly result: Promise<DialogResult<T>>;
  /** Whether it has settled. */
  readonly settled: boolean;
  /** False when it had settled already. */
  resolve: (data: T) => boolean;
  cancel: (reason: DialogCancelReason) => boolean;
  fail: (error: DialogError) => boolean;
}

export function dialogSettler<T>(): DialogSettler<T> {
  let done = false;
  let settle: (r: DialogResult<T>) => void = () => undefined;
  let reject: (e: DialogError) => void = () => undefined;
  const result = new Promise<DialogResult<T>>((res, rej) => {
    settle = res;
    reject = rej;
  });
  const once = (run: () => void) => {
    if (done) return false;
    done = true;
    run();
    return true;
  };
  return {
    result,
    get settled() {
      return done;
    },
    resolve: (data) => once(() => { settle({ status: "resolved", data }); }),
    cancel: (reason) => once(() => { settle({ status: "cancelled", reason }); }),
    fail: (error) => once(() => { reject(error); }),
  };
}
