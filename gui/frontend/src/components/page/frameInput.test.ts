import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { callName, type CommandView } from "@/api/command";
import { useCommandsStore } from "@/stores/commands";
import { resetLayout } from "@/stores/layout";
import { pane, seedLayout, space, tab, layoutOf } from "@/test/shellLayout";
import { CHORD_GAP_MS, forwardFrameChord } from "./frameInput";

function cmd(call: string, keybindings: string[], extra: Partial<CommandView> = {}): CommandView {
  return { name: callName(call), call, title: call, description: "", category: "X", args: [], keybindings, available: true, ...extra };
}

const T = { key: "t", code: "KeyT", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false };
const SHIFT_T = { ...T, key: "T", shiftKey: true };

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["performance"] });
  useCommandsStore.setState({ commands: [cmd("terminal.new", ["cmd+t"]), cmd("tab.reopen", ["cmd+shift+t"]), cmd("thread.send", ["cmd+enter"], { answersForUser: true })] });
  await seedLayout(layoutOf([space(pane("p-1", [tab("t-1", "file")]), "p-1", { id: "sp-1" })]));
});
afterEach(() => {
  useCommandsStore.setState({ commands: [] });
  resetLayout();
  vi.useRealTimers();
});

it("replays a chord the host saw pressed each time, also twice quickly, as the shell runs a key held down", () => {
  const replay = vi.fn();
  const last = { current: -Infinity };
  forwardFrameChord(T, "p-1", last, replay, { vouched: true });
  vi.advanceTimersByTime(10);
  forwardFrameChord(T, "p-1", last, replay, { vouched: true });
  expect(replay).toHaveBeenCalledTimes(2);
  // The key-down it makes carries where it came from (keys/pageKeys.ts).
  expect(replay).toHaveBeenLastCalledWith(T, { paneId: "p-1", vouched: true });
});

it("takes one chord no one saw pressed per CHORD_GAP_MS, and only one on the list", () => {
  const replay = vi.fn();
  const last = { current: -Infinity };
  forwardFrameChord(T, "p-1", last, replay);
  expect(replay).not.toHaveBeenCalled();
  forwardFrameChord(SHIFT_T, "p-1", last, replay);
  vi.advanceTimersByTime(CHORD_GAP_MS - 1);
  forwardFrameChord(SHIFT_T, "p-1", last, replay);
  expect(replay).toHaveBeenCalledTimes(1);
  // A chord no one saw, right after one that the host did: the gap holds it back.
  forwardFrameChord(T, "p-1", last, replay, { vouched: true });
  forwardFrameChord(SHIFT_T, "p-1", last, replay);
  expect(replay).toHaveBeenCalledTimes(2);
});

it("never replays a chord that answers for the user, seen pressed or not", () => {
  const replay = vi.fn();
  const enter = { key: "Enter", code: "Enter", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false };
  forwardFrameChord(enter, "p-1", { current: -Infinity }, replay, { vouched: true });
  forwardFrameChord(enter, "p-1", { current: -Infinity }, replay);
  expect(replay).not.toHaveBeenCalled();
});
