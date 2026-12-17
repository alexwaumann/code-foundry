import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEmberStore } from "@/stores/ember";
import { EmberWorld } from "@/test/emberBoard";
import { LiveFlame } from "./LiveFlame";

const flame = () => screen.getByTestId("ember-flame");
const pose = () => flame().dataset.motion;
function tick(ms: number) {
  act(() => { vi.advanceTimersByTime(ms); });
}

// jsdom exposes WebkitAnimation but no AnimationEvent, so React listens
// for the prefixed name on this platform.
function animationEnd(node: Element) {
  fireEvent(node, new Event("webkitAnimationEnd", { bubbles: true }));
}
function finish() {
  const sprite = flame().querySelector(".sprite");
  if (!sprite) throw new Error("missing sprite");
  animationEnd(sprite);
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
    expect(flame().querySelectorAll(".paw")).toHaveLength(2);
    finish();
    expect(pose()).toBeUndefined();
    for (const expected of ["focus", "typing", "focus", "typing", "focus", "typing", "sneeze", "focus"]) {
      tick(8500);
      expect(pose()).toBe(expected);
      finish();
    }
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
    expect(flame().querySelector(".call")).toBeTruthy();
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
    expect(flame().querySelector("animate")).toBeNull();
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

  it("lets a finish play through a tap and returns to status when the sprite itself settles", () => {
    render(<LiveFlame state="idle" size="pane" active />);
    fireEvent.pointerEnter(flame());
    expect(pose()).toBe("hello");
    fireEvent.pointerDown(flame(), { button: 0 });
    expect(pose()).toBe("boop");
    act(() => { useEmberStore.setState({ lastCelebration: "twirl" }); });
    fireEvent.pointerDown(flame(), { button: 0 });
    const orbit = flame().querySelector(".orbit");
    if (!orbit) throw new Error("missing orbit");
    animationEnd(orbit);
    expect(flame().dataset.celebration).toBe("twirl");
    finish();
    expect(flame().dataset.celebration).toBeUndefined();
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
