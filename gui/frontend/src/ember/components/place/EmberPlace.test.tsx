import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useUiStore } from "@/stores/ui";
import { useEmberStore } from "@/ember/stores/ember";
import { EMBER_THREAD, EmberWorld, putEmberThread, setEmberEnabled } from "@/ember/test/emberBoard";
import { BoardSurface } from "../BoardSurface";
import { EmberPlace } from "./EmberPlace";

// The board stream is the store's; the test publishes boards itself.
vi.mock("@/ember/stores/ember", async (orig) => ({ ...(await orig<typeof import("@/ember/stores/ember")>()), holdEmberBoard: () => () => undefined }));

/** jsdom lays nothing out, so Ember turns up in its places and never flies (roamer.test.ts does). */
const row = <EmberPlace key="row" name="row" size="row" state="idle" />;
const rail = <EmberPlace key="rail" name="rail" size="rail" state="idle" />;
const header = <EmberPlace key="header" name="header" size="pane" state="idle" />;

/** Which places have a flame, and which have warm coals. */
const seen = () => screen.getAllByTestId("ember-place").map((el) =>
  [el.dataset.place, el.querySelector(".cf-flame") ? "flame" : "", el.querySelector(".cf-ember-coals[data-lit]") ? "coals" : ""].filter(Boolean).join(" "));
const select = (id: string) => { act(() => { useUiStore.setState({ selection: { kind: "thread", id } }); }); };

beforeEach(() => {
  setEmberEnabled(true);
  putEmberThread();
  useUiStore.setState({ selection: { kind: "thread", id: "s-1" } });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useEmberStore.setState({ board: null });
});

describe("a place for Ember", () => {
  it("has the one flame, and coals in the sidebar while it is in its chat", () => {
    vi.useFakeTimers();
    const { rerender } = render(<>{row}</>);
    expect(seen()).toEqual(["row flame"]);
    select(EMBER_THREAD);
    // It waits where it is, and leaves no coals before it leaves.
    expect(seen()).toEqual(["row flame"]);
    rerender(<>{row}{header}</>);
    act(() => { vi.advanceTimersByTime(300); });
    expect(seen()).toEqual(["row coals", "header flame"]);
    // The sidebar folds meanwhile.
    rerender(<>{rail}{header}</>);
    expect(seen()).toEqual(["rail coals", "header flame"]);
    // Another thread, with the chat still showing in a pane beside it.
    select("s-1");
    expect(seen()).toEqual(["rail flame", "header"]);
    act(() => { setEmberEnabled(false); });
    expect(seen()).toEqual(["rail coals", "header"]);
    act(() => { setEmberEnabled(true); });
    expect(seen()).toEqual(["rail flame", "header"]);
  });

  it("leaves coals in the empty board's tray while Ember is in the chat beside it", () => {
    act(() => { useEmberStore.setState({ board: { ...new EmberWorld().board(), tasks: [], timers: [] } }); });
    render(<>{row}<BoardSurface /></>);
    const tray = () => screen.getByTestId("ember-board-empty");
    expect([tray().querySelector(".cf-flame") !== null, tray().querySelector(".cf-ember-coals") !== null]).toEqual([true, false]);
    cleanup();
    select(EMBER_THREAD);
    render(<>{row}{header}<BoardSurface /></>);
    expect([tray().querySelector(".cf-flame") !== null, tray().querySelector(".cf-ember-coals") !== null]).toEqual([false, true]);
  });
});
