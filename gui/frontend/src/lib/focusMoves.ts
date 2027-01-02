/**
 * Whether the user moved the keyboard after a window-wide focus request (ui promptFocusSeq,
 * contentFocusSeq) was made. The surface that serves a request may mount well after it (a
 * thread's composer is keyed by thread), and by then the user may have gone somewhere else,
 * even back to where they were: what had the keyboard as it mounts says nothing about that.
 *
 * A move is a focus change that follows a key or pointer press made after the request. What
 * the request's own gesture does to the focus (a menu that closes, a pane that takes it) comes
 * before any later press, so it is not the user's.
 */
export interface FocusMoves {
  /** A key or pointer press. */
  input: () => void;
  /** The focus changed. */
  moved: () => void;
  /** A mark for a request made now. */
  mark: () => number;
  /** The user moved the keyboard since `mark` was taken. */
  movedSince: (mark: number) => boolean;
}

export function focusMoves(): FocusMoves {
  let inputs = 0;
  let movedAt = 0;
  return {
    input: () => {
      inputs++;
    },
    moved: () => {
      movedAt = inputs;
    },
    mark: () => inputs,
    movedSince: (mark) => movedAt > mark,
  };
}

const moves = focusMoves();
let requestMark = 0;

// Capture on the window, added when the module loads (stores/ui.ts imports it): ahead of every
// handler that makes a request, so the press that makes one is counted before it.
if (typeof window !== "undefined") {
  window.addEventListener("keydown", moves.input, true);
  window.addEventListener("pointerdown", moves.input, true);
  window.addEventListener("focusin", moves.moved, true);
}

/**
 * The latest focus request came from outside the window (a call that took the user's focus:
 * shell/keyboardFollows.ts): its mark, for keyboardPressedSince; null for one of the window's own.
 */
let outsideMark: number | null = null;

/** A focus request was made (stores/ui.ts, on each promptFocusSeq or contentFocusSeq). */
export function noteFocusRequest(): void {
  requestMark = moves.mark();
  outsideMark = null;
}

/** The request just made (noteFocusRequest) came from outside the window, when the keyboard followed `mark`. */
export function noteOutsideRequest(mark: number): void {
  outsideMark = mark;
}

/** The mark of the latest focus request. */
export function focusRequestMark(): number {
  return requestMark;
}

/** The mark of the latest focus request when it came from outside the window, else null. */
export function outsideRequestMark(): number | null {
  return outsideMark;
}

/** A mark for a request of another kind made now (shell/pageKeyboard.ts), for keyboardMovedSince. */
export function keyboardMark(): number {
  return moves.mark();
}

/** The user moved the keyboard since the request with this mark. */
export function keyboardMovedSince(mark: number): boolean {
  return moves.movedSince(mark);
}

/**
 * The user pressed a key or the pointer since `mark`, wherever the keyboard stayed: typing on in
 * a field moves no focus, but overtakes a request from outside the window all the same.
 */
export function keyboardPressedSince(mark: number): boolean {
  return moves.mark() > mark;
}
