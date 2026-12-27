import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { EmberFollowUpView } from "@/ember/api/emberFollowUps";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useEmberStore } from "@/ember/stores/ember";
import { EMBER_THREAD, EmberWorld, setEmberEnabled } from "@/ember/test/emberBoard";
import { EmberAgendaHost, FollowUpClock } from "./EmberAgendaHost";

const base = Date.now();
const follow = (id: string, state: EmberFollowUpView["state"], atMs = base + 3_600_000): EmberFollowUpView => ({
  id, requestId: id, state, title: id, atMs, updatedAtMs: base, createdAtMs: base - 1000, project: "Atlas",
  instruction: "check", revision: 1, outcome: "", question: "", choices: [], events: [],
});
const show = (followUps: EmberFollowUpView[]) => {
  setEmberEnabled(true);
  act(() => { useEmberStore.setState({ board: { ...new EmberWorld().board(), followUps } }); });
  render(<TooltipProvider><EmberAgendaHost threadId={EMBER_THREAD} header={<FollowUpClock threadId={EMBER_THREAD} />}><textarea /></EmberAgendaHost></TooltipProvider>);
  return screen.queryByTestId("ember-follow-up-clock");
};

afterEach(() => {
  cleanup();
  useEmberStore.setState({ board: null });
});

describe("the follow-up clock beside the ⋯ menu", () => {
  it("is not there without follow-ups", () => {
    expect(show([follow("done", "delivered")])).toBeNull();
  });

  it("shows the next one's time and how many are coming", () => {
    const clock = show([follow("a", "scheduled"), follow("b", "scheduled", base + 7_200_000)]);
    expect(clock?.getAttribute("aria-label")).toMatch(/^Next follow-up · a · .* · 2 upcoming$/);
    expect(clock?.textContent).toMatch(/2 upcoming$/);
  });

  it("says Needs you, amber, while follow-ups wait on the user, with nothing scheduled too", () => {
    const clock = show([follow("asks", "needs"), follow("offline", "missed")]);
    expect(clock?.textContent).toBe("Needs you2");
    expect(clock?.getAttribute("aria-label")).toBe("2 follow-ups need you · 0 upcoming");
    expect(clock?.className).toContain("text-cf-warning-text");
  });
});
