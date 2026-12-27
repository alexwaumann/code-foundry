import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FlameState } from "@/ember/lib/ember";
import { useEmberStore } from "@/ember/stores/ember";
import { useUiStore } from "@/stores/ui";
import { EMBER_THREAD, EmberWorld, putEmberThread, setEmberEnabled } from "@/ember/test/emberBoard";
import { tooltipText } from "@/test/tooltip";

const opened = vi.hoisted(() => [] as string[]);
vi.mock("@/stores/openThread", () => ({ openThread: (id: string) => { opened.push(id); } }));
const { HeaderSparks } = await import("./EmberSparks");
const { EmberLife } = await import("./LiveFlame");
const { EmberPlace } = await import("./place/EmberPlace");
const { emberCrew, emberRig } = await import("./place/ember");

const PUT = "s-ember-team-put";
const POST = "s-ember-team-post";

/** The header's own boxes: 56 px of Ember in the middle of 600, and a group of buttons at each end. */
let buttons = 100;
function Header({ state = "working" }: { state?: FlameState }) {
  const left = useRef<HTMLSpanElement>(null);
  const right = useRef<HTMLSpanElement>(null);
  return (
    <header data-pane-header>
      <EmberLife rig={emberRig} crew={emberCrew} state={state} />
      <EmberPlace id="header" name="header" size="pane" state={state} />
      <span ref={left} data-box="left" />
      <HeaderSparks place="header" threadId={EMBER_THREAD} left={left} right={right} />
      <span ref={right} data-box="right" />
    </header>
  );
}
function Row({ life = true }: { life?: boolean }) {
  const count = useRef<HTMLSpanElement>(null);
  return (
    <div>
      {life && <EmberLife rig={emberRig} crew={emberCrew} state="working" />}
      <EmberPlace name="row" size="row" state="working" count={count} />
      <span ref={count} data-box="count" />
    </div>
  );
}

const select = (id: string) => { useUiStore.setState({ selection: { kind: "thread", id } }); };

let world: EmberWorld;
let visible = "visible";
beforeEach(() => {
  vi.useFakeTimers();
  opened.length = 0;
  buttons = 100;
  visible = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visible as DocumentVisibilityState);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(56);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const box = this.getAttribute("data-box");
    if (box === "left") return new DOMRect(0, 0, buttons, 20);
    if (box === "right") return new DOMRect(600 - buttons, 0, buttons, 20);
    if (box === "count") return new DOMRect(150, 0, 60, 16);
    if (this.hasAttribute("data-pane-header")) return new DOMRect(0, 0, 600, 82);
    return new DOMRect(272, 20, 56, 0);
  });
  setEmberEnabled(true);
  putEmberThread();
  select(EMBER_THREAD);
  world = new EmberWorld();
  world.publish();
});
afterEach(() => {
  cleanup();
  emberRig.cancel();
  // Ember gives up waiting for a place, so the next test has a frame loop of its own.
  vi.advanceTimersByTime(3000);
  useEmberStore.setState({ board: null, error: null, run: 0, lastCelebration: null });
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function tick(ms: number) { act(() => { vi.advanceTimersByTime(ms); }); }
const flame = () => screen.getByTestId("ember-flame").dataset;
const sparks = () => screen.queryAllByTestId("ember-spark");
const arts = () => screen.queryAllByTestId("ember-spark-art");
const named = () => sparks().map((el) => el.dataset.thread);

describe("the sparks in Ember's header", () => {
  it("are buttons from left to right, each naming its thread and what it does, that open it", () => {
    render(<Header />);
    expect(sparks().map((el) => el.getAttribute("aria-label"))).toEqual([
      "Notes API: validate PUT /notes/:id: Rejecting unknown fields",
      "Lead: notes API input validation: Schema done; handlers in Notes API: validate POST /notes and Notes API: validate PUT /notes/:id",
      "Release notes for 0.20: Drafting the notes",
      "Notes API: validate POST /notes: Working",
    ]);
    const [put] = sparks();
    if (!put) throw new Error("no spark");
    expect(tooltipText(put)).toBe("Notes API: validate PUT /notes/:idRejecting unknown fields");
    fireEvent.click(put);
    expect(opened).toEqual([PUT]);
    expect(flame().motion).toBeUndefined();
  });

  it("say who needs you", () => {
    render(<Header />);
    act(() => { world.status(PUT, "attention", "question: 404 or 422?"); });
    const asking = sparks().filter((el) => el.dataset.asks);
    expect(asking.map((el) => el.getAttribute("aria-label"))).toEqual(["Notes API: validate PUT /notes/:id: Needs input"]);
    // It stayed where it was.
    expect(named()[0]).toBe(PUT);
  });

  it("give way to a number where the header has no room for them", () => {
    buttons = 230;
    render(<Header />);
    expect(sparks()).toHaveLength(1);
    expect(screen.getByTestId("ember-sparks-more").textContent).toBe("+3");
    cleanup();
    buttons = 280;
    render(<Header />);
    expect(sparks()).toHaveLength(0);
    expect(screen.queryByTestId("ember-sparks-more")).toBeNull();
  });

  it("come and go with the board, and Ember with them", () => {
    render(<Header />);
    act(() => { world.status(PUT, "attention", "finished"); });
    expect(flame().motion).toBe("return");
    expect(named()).not.toContain(PUT);
    expect(arts()).toHaveLength(4);
    tick(2000);
    expect(arts()).toHaveLength(3);
    act(() => { world.status(PUT, "busy", "working"); });
    expect(flame().motion).toBe("send");
    expect(named()).toContain(PUT);
    tick(2000);
    expect(arts()).toHaveLength(4);
    expect(flame().motion).not.toBe("send");
  });

  it.each([
    ["a reconnect", () => { useEmberStore.setState({ error: "reconnecting" }); }, 1],
    ["a new stream", () => undefined, 2],
    ["time out of sight", () => { visible = "hidden"; }, 1],
  ])("are simply there after %s", (_what, happen, run) => {
    useEmberStore.setState({ run: 1 });
    render(<Header />);
    act(() => {
      happen();
      const worker = world.workers.find((w) => w.id === PUT);
      if (worker) Object.assign(worker, { status: "attention", statusReason: "finished" });
      useEmberStore.setState({ board: world.board(), error: null, run });
    });
    expect(flame().motion).toBeUndefined();
    expect(named()).toHaveLength(3);
  });

  it("are all home before the board's finish is celebrated, once", () => {
    render(<Header />);
    const celebrations: string[] = [];
    act(() => {
      for (const id of ["s-ember-notes", POST, PUT]) world.status(id, "attention", "finished");
      world.status("s-ember-lead", "attention", "finished");
      useEmberStore.setState({ lastCelebration: "twirl" });
    });
    expect(flame().motion).toBe("return");
    for (let ms = 0; ms < 6000; ms += 50) {
      tick(50);
      const now = flame().celebration;
      if (now && !celebrations.length) expect(arts()).toHaveLength(0);
      if (now !== celebrations.at(-1)) celebrations.push(now ?? "");
    }
    expect(celebrations.filter(Boolean)).toEqual(["twirl"]);
  });

  it("disturb neither a celebration nor an Ember that needs you, and come and go on their own", () => {
    const { rerender } = render(<Header />);
    act(() => { useEmberStore.setState({ lastCelebration: "burst" }); });
    tick(50);
    act(() => { world.status(PUT, "attention", "finished"); });
    expect(flame().celebration).toBe("burst");
    tick(2000);
    expect(arts()).toHaveLength(3);
    rerender(<Header state="attention" />);
    act(() => { world.status(PUT, "busy", "working"); });
    act(() => { world.status(POST, "attention", "finished"); });
    expect(flame().motion).toBeUndefined();
    tick(2000);
    expect(arts()).toHaveLength(3);
    expect(named()).toContain(PUT);
  });
});

describe("the sparks of the sidebar's row", () => {
  beforeEach(() => { select("s-1"); });

  it("fly to the number of threads and home from it, and nothing stays", () => {
    render(<Row />);
    expect(arts()).toHaveLength(0);
    expect(sparks()).toHaveLength(0);
    act(() => { world.status(PUT, "attention", "finished"); });
    expect(flame().motion).toBe("return");
    expect(arts()[0]?.style.transform).toMatch(/^translate\(-/);
    tick(2000);
    expect(arts()).toHaveLength(0);
    act(() => { world.status(PUT, "busy", "working"); });
    expect(flame().motion).toBe("send");
    tick(400);
    expect(arts()).toHaveLength(1);
    tick(1500);
    expect(arts()).toHaveLength(0);
  });

  it("have one place with Ember: as buttons in its chat, as a number in the sidebar", () => {
    select(EMBER_THREAD);
    const { rerender } = render(<><Row life={false} /><Header /></>);
    act(() => { vi.advanceTimersByTime(500); });
    expect(arts()).toHaveLength(4);
    expect(sparks()).toHaveLength(4);
    // Another thread, with the chat still showing beside it.
    act(() => { select("s-1"); });
    expect(sparks()).toHaveLength(0);
    tick(1500);
    expect(arts()).toHaveLength(0);
    act(() => { select(EMBER_THREAD); });
    tick(1500);
    expect(arts()).toHaveLength(4);
    rerender(<Row life={false} />);
    expect(sparks()).toHaveLength(0);
  });
});
