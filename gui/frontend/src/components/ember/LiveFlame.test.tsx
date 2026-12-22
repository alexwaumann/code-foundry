import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEmberStore } from "@/stores/ember";
import { EmberWorld } from "@/test/emberBoard";
import { LiveFlame } from "./LiveFlame";

const flame = () => screen.getByTestId("ember-flame");
const pose = () => flame().dataset.motion;
function tick(ms: number) {
  act(() => { vi.advanceTimersByTime(ms); });
}

/** Let the gesture play to its end on the rig's own clock. */
function finish() {
  for (let ms = 0; ms < 4000 && (pose() ?? flame().dataset.celebration); ms += 100) tick(100);
}
const opacity = (part: string) => Number(flame().querySelector(`[data-part="${part}"]`)?.getAttribute("opacity"));
function tap(times: number, every = 200) {
  for (let i = 0; i < times; i++) {
    if (i) tick(every);
    fireEvent.pointerDown(flame(), { button: 0 });
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0);
});
afterEach(() => {
  cleanup();
  useEmberStore.setState({ board: null, error: null, lastCelebration: null });
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("Ember's live gestures", () => {
  it("keeps one work clock across thinking and working, sneezes rarely, then stretches after a long run", () => {
    const { rerender } = render(<LiveFlame state="thinking" size="pane" active />);
    tick(1500);
    rerender(<LiveFlame state="working" size="pane" active />);
    tick(700);
    expect(pose()).toBe("typing");
    tick(400);
    expect([opacity("left"), opacity("right")]).toEqual([1, 1]);
    // Each comes 8.5 s after the last, which has let go of the flame well before.
    tick(4000);
    expect(pose()).toBeUndefined();
    tick(4100);
    for (const expected of ["focus", "typing", "focus", "typing", "focus", "typing", "sneeze", "focus"]) {
      expect(pose()).toBe(expected);
      tick(4000);
      expect(pose()).toBeUndefined();
      tick(4500);
    }
    finish();
    rerender(<LiveFlame state="idle" size="pane" active />);
    tick(1400);
    expect(pose()).toBeUndefined();
    tick(700);
    expect(pose()).toBe("stretch");
    rerender(<LiveFlame state="thinking" size="pane" active />);
    expect(pose()).toBeUndefined();
  });

  it("drops a work pose for a prompt, and waiting on the user doesn't earn a stretch", () => {
    const { rerender } = render(<LiveFlame state="working" size="row" active />);
    tick(3000);
    expect(pose()).toBe("typing");
    rerender(<LiveFlame state="attention" size="row" active />);
    tick(90_000);
    expect(opacity("call")).toBe(1);
    expect(pose()).toBeUndefined();
    rerender(<LiveFlame state="idle" size="row" active />);
    tick(5000);
    expect(pose()).toBeUndefined();
  });

  it("greets live worker changes, including team members, without replaying snapshots or reconnects", () => {
    const world = new EmberWorld();
    const { rerender } = render(<LiveFlame state="working" size="pane" active />);
    act(() => { world.publish(); });
    expect(pose()).toBeUndefined();
    act(() => { world.status("s-ember-team-put", "idle"); });
    expect(pose()).toBe("return");
    finish();
    act(() => { world.status("s-ember-team-put", "busy"); });
    expect(pose()).toBe("send");
    rerender(<LiveFlame state="working" size="pane" active={false} />);
    expect(pose()).toBeUndefined();
    act(() => { world.status("s-ember-team-put", "idle"); });
    rerender(<LiveFlame state="working" size="pane" active />);
    act(() => {
      useEmberStore.setState({ error: "reconnecting" });
      world.status("s-ember-team-put", "busy");
    });
    expect(pose()).toBeUndefined();
    const next = world.board();
    act(() => {
      useEmberStore.setState({ board: { ...next, resetId: "new-chat", tasks: [] } });
    });
    expect(pose()).toBeUndefined();
  });

  it("lets a finish play through a tap and then returns to the status", () => {
    render(<LiveFlame state="idle" size="pane" active />);
    fireEvent.pointerEnter(flame());
    expect(pose()).toBe("hello");
    fireEvent.pointerDown(flame(), { button: 0 });
    expect(pose()).toBe("boop");
    act(() => { useEmberStore.setState({ lastCelebration: "twirl" }); });
    fireEvent.pointerDown(flame(), { button: 0 });
    tick(300);
    expect(flame().dataset.celebration).toBe("twirl");
    finish();
    expect(flame().dataset.celebration).toBeUndefined();
    expect(pose()).toBeUndefined();
  });

  it("is made dizzy by five quick taps, not by four or by five slow ones", () => {
    render(<LiveFlame state="idle" size="pane" active />);
    tap(4);
    expect(pose()).toBe("boop");
    tick(1600);
    tap(5, 450);
    expect(pose()).toBe("boop");
    tick(1600);
    tap(5);
    expect(pose()).toBe("dizzy");
    tick(500);
    expect(opacity("swirls")).toBe(1);
    // Another tap doesn't wake it early, and it comes round by itself.
    tap(1);
    expect(pose()).toBe("dizzy");
    finish();
    expect(pose()).toBeUndefined();
  });

  it("is not dizzy while it needs you, whichever came first", () => {
    const { rerender } = render(<LiveFlame state="working" size="pane" active />);
    tap(5);
    expect(pose()).toBe("dizzy");
    rerender(<LiveFlame state="attention" size="pane" active />);
    expect(pose()).toBeUndefined();
    tap(5);
    expect(pose()).toBe("boop");
  });

  it("renders nothing for a gesture, and leaves a still flame alone", () => {
    let renders = 0;
    const flameIn = (active: boolean) => (
      <Profiler id="flame" onRender={() => { renders++; }}><LiveFlame state="idle" size="pane" active={active} /></Profiler>
    );
    const { rerender } = render(flameIn(true));
    const before = renders;
    tap(5);
    tick(4000);
    expect(renders).toBe(before);
    rerender(flameIn(false));
    tick(100);
    expect(vi.getTimerCount()).toBe(0);
    tap(1);
    expect(pose()).toBeUndefined();
  });

  it("waves once after a minute away, never on an ordinary focus change or a duplicate focus event", () => {
    const focused = vi.spyOn(document, "hasFocus");
    const focus = (yes: boolean) => {
      focused.mockReturnValue(yes);
      window.dispatchEvent(new Event(yes ? "focus" : "blur"));
      tick(100);
    };
    render(<LiveFlame state="idle" size="hero" active />);
    focus(false);
    tick(1000);
    focus(true);
    expect(pose()).toBeUndefined();
    focus(false);
    tick(61_000);
    focus(true);
    expect(pose()).toBe("wave");
    finish();
    focus(true);
    expect(pose()).toBeUndefined();
  });
});
