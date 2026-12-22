import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Profiler, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FlameState } from "@/lib/ember";
import { useEmberStore } from "@/stores/ember";
import { EmberWorld } from "@/test/emberBoard";
import { EmberLife, LiveFlame } from "./LiveFlame";
import { EmberRig } from "./rig/rig";

/** Ember in one place, with the life it has in all of them. */
function Ember({ state, away = false, rig: given }: { state: FlameState; away?: boolean; rig?: EmberRig }) {
  const [own] = useState(() => new EmberRig({ status: state }));
  const rig = given ?? own;
  return <><EmberLife rig={rig} state={state} />{!away && <LiveFlame rig={rig} state={state} size="pane" />}</>;
}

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
    const { rerender } = render(<Ember state="thinking" />);
    tick(1500);
    rerender(<Ember state="working" />);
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
    rerender(<Ember state="idle" />);
    tick(1400);
    expect(pose()).toBeUndefined();
    tick(700);
    expect(pose()).toBe("stretch");
    rerender(<Ember state="thinking" />);
    expect(pose()).toBeUndefined();
  });

  it("drops a work pose for a prompt, and waiting on the user doesn't earn a stretch", () => {
    const { rerender } = render(<Ember state="working" />);
    tick(3000);
    expect(pose()).toBe("typing");
    rerender(<Ember state="attention" />);
    tick(90_000);
    expect(opacity("call")).toBe(1);
    expect(pose()).toBeUndefined();
    rerender(<Ember state="idle" />);
    tick(5000);
    expect(pose()).toBeUndefined();
  });

  it("greets live worker changes, including team members, without replaying snapshots or reconnects", () => {
    const world = new EmberWorld();
    const { rerender } = render(<Ember state="working" />);
    act(() => { world.publish(); });
    expect(pose()).toBeUndefined();
    act(() => { world.status("s-ember-team-put", "idle"); });
    expect(pose()).toBe("return");
    finish();
    act(() => { world.status("s-ember-team-put", "busy"); });
    expect(pose()).toBe("send");
    rerender(<Ember state="working" />);
    finish();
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
    render(<Ember state="idle" />);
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
    render(<Ember state="idle" />);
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
    const { rerender } = render(<Ember state="working" />);
    tap(5);
    expect(pose()).toBe("dizzy");
    rerender(<Ember state="attention" />);
    expect(pose()).toBeUndefined();
    tap(5);
    expect(pose()).toBe("boop");
  });

  it("renders nothing for a gesture", () => {
    let renders = 0;
    render(<Profiler id="flame" onRender={() => { renders++; }}><Ember state="idle" /></Profiler>);
    const before = renders;
    tap(5);
    tick(4000);
    expect(renders).toBe(before);
  });

  it("goes on with its life between two places, but starts no work pose while it is held", () => {
    const rig = new EmberRig({ status: "working" });
    const { rerender } = render(<Ember state="working" rig={rig} />);
    rerender(<Ember state="working" rig={rig} away />);
    rig.hold({ sq: .3 });
    tick(3500);
    expect(rig.gesture).toBeNull();
    rig.hold(null);
    act(() => { useEmberStore.setState({ lastCelebration: "twirl" }); });
    expect(rig.gesture).toBe("twirl");
    rerender(<Ember state="working" rig={rig} />);
    expect(flame().dataset.celebration).toBe("twirl");
  });

  it("waves once after a minute away, never on an ordinary focus change or a duplicate focus event", () => {
    const focused = vi.spyOn(document, "hasFocus");
    const focus = (yes: boolean) => {
      focused.mockReturnValue(yes);
      window.dispatchEvent(new Event(yes ? "focus" : "blur"));
      tick(100);
    };
    render(<Ember state="idle" />);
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
