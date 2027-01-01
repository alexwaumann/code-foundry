/**
 * What a click or key press lets a page do, for a plugin's page and a self-contained one. The
 * window's native view says which real input a message of the page came just after, if any
 * (PageHandle.press). That lets it start actions, as many as it likes, and so does each of them
 * while it runs and for a moment after, so one can follow another. A page that goes on like that
 * has to stop a minute after the click. The user's yes in a dialog that an action opened is as
 * good as a click, and so is their answer in the app's own dialog or picker that it opened (ask,
 * pick), which may take them longer than the minute; a no ends it all. A question's button
 * (dialog.show) is such an answer, and closing it such a no (questionAnswer). A call that only reads (a read, a fetch, a credential's
 * status) and came while the page could act holds that too, so that a page can read what it acts
 * on: it gains nothing that the minute does not bound. A watch holds nothing, as it never ends.
 */

/**
 * Where a page is for the user. "covered": under something the app draws over it, such as the
 * question for its own act, where it gets no input but keeps what its click let it do. "away":
 * behind another tab, where what it had ends (PageGesture.reset).
 */
export type PageSight = "shown" | "covered" | "away";

/** How long after the end of an action the next can start. The native view has the same for an input. */
const followMs = 2000;
/** How long after a click it is over, whatever still follows. */
const mostMs = 60_000;

/**
 * What the user's answer in an operation that waits for them is for the click: a question's button
 * (dialog.show, resolved) or a pick agrees; closing the question (cancelled) or the picker (closed)
 * declines, so that a page that asks again after each answer stops at the first close and the user
 * is not held in a row of them.
 */
export function questionAnswer(data: unknown): "agreed" | "declined" {
  if (typeof data !== "object" || data === null) return "agreed";
  return ("status" in data && data.status === "cancelled") || ("closed" in data && data.closed === true) ? "declined" : "agreed";
}

/** An action that has started. */
export interface GestureAction {
  /** The user said yes to what it asked. */
  agreed: () => void;
  /** The page hears how it went. `declined`: the user said no. */
  end: (declined?: boolean) => void;
}

const none = () => ({
  /** The last input, and how many clicks there were with it: inputs and picks in the tab's menu. */
  press: 0, clicks: 0,
  since: -Infinity,
  /** The actions that run, and when the last one ended. */
  running: 0, ended: -Infinity,
  over: false,
});

export class PageGesture {
  private state = none();

  /** Whether the page may start an action now. `press` is the input it came just after, later ones higher, 0 for none. */
  allows(press: number): boolean {
    const { state } = this;
    if (press > state.press) {
      state.press = press;
      this.click();
    }
    const now = performance.now();
    return !state.over && now - state.since < mostMs && (press !== 0 || state.running > 0 || now - state.ended < followMs);
  }

  /** One that was allowed starts. */
  start(): GestureAction {
    const { state } = this, { clicks } = state;
    state.running++;
    return {
      agreed: () => { state.since = performance.now(); },
      end: declined => {
        state.running--;
        state.ended = performance.now();
        // A click since then is for something else.
        if (declined && clicks === state.clicks) state.over = true;
      },
    };
  }

  /** A call that only reads, which holds the press until it answers if the press allows it now (allows). */
  hold(press: number): Pick<GestureAction, "end"> | undefined {
    if (!this.allows(press)) return undefined;
    const { end } = this.start();
    // Its answer is no yes, and it cannot be declined.
    return { end: () => { end(); } };
  }

  /** The user chose something of the page's in the app's own menu, which is a click in the page. */
  pick() {
    this.click();
    this.state.ended = performance.now();
  }

  /** The page is another one, or behind another tab. */
  reset() {
    this.state = none();
  }

  private click() {
    this.state.clicks++;
    this.state.since = performance.now();
    this.state.over = false;
  }
}
