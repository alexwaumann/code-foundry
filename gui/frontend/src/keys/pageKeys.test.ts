import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callName, type CommandView } from "@/api/command";
import { forwardFrameChord, replayKey } from "@/components/page/frameInput";
import { contextKey, getUiContext } from "@/stores/context";
import { useCommandsStore } from "@/stores/commands";
import { resetLayout } from "@/stores/layout";
import { pane, seedLayout, space, tab, layoutOf } from "@/test/shellLayout";
import { installKeybindings } from "./bindings";
import { pageKeyEvent, pageKeyOf } from "./pageKeys";

/*
 * A key the shell replays from a page (frameInput.ts) on a command list for an older context: the
 * keymap lists again and looks the key up once more (bindings.ts startWhenListed). What it finds
 * then runs only by the rule the key was let through by (frameKeys.ts), for that command.
 */

const runCommandForResult = vi.hoisted(() => vi.fn(() => Promise.resolve(null)));
// The re-list a key on a stale list waits for: a test sets what it lists.
const relist = vi.hoisted(() => ({ run: (): void => undefined }));
vi.mock("@/stores/commands", async (orig) => ({
  ...(await orig<typeof import("@/stores/commands")>()),
  runCommandForResult,
  refreshCommands: vi.fn(() => {
    relist.run();
    return Promise.resolve();
  }),
  whenListed: vi.fn(() => Promise.resolve()),
}));

// What backing out of a subagent's view does in this window (its presenter).
const leaveSubagent = vi.hoisted(() => vi.fn());
vi.mock("@/stores/subagentView", async (orig) => ({ ...(await orig<typeof import("@/stores/subagentView")>()), leaveSubagent }));

function cmd(call: string, keybindings: string[], extra: Partial<CommandView> = {}): CommandView {
  return { name: callName(call), call, title: call, description: "", category: "X", args: [], keybindings, available: true, ...extra };
}

const E = { key: "e", code: "KeyE", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false };
const L = { key: "l", code: "KeyL", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false };
const ESCAPE = { key: "Escape", code: "Escape", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };

let frame: HTMLIFrameElement;
let uninstall: () => void;

/** The list is for an older context, with `before` on it; the re-list brings `after`. */
function stale(before: CommandView[], after: CommandView[]): void {
  useCommandsStore.setState({ commands: before, contextKey: "older" });
  relist.run = () => {
    useCommandsStore.setState({ commands: after, contextKey: contextKey(getUiContext()) });
  };
}

/** The page in pane p-1 sends `init`, as frame.js does; `vouched`: the window saw it pressed there. */
function fromPage(init: KeyboardEventInit, vouched: boolean): void {
  forwardFrameChord(init, "p-1", { current: -Infinity }, (key, origin) => { replayKey(frame, key, origin); }, { vouched });
}

/** Whatever the late lookup would start has had its chance. */
async function settled(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["performance"] });
  await seedLayout(layoutOf([space(pane("p-1", [tab("t-1", "file")]), "p-1", { id: "sp-1" })]));
  document.body.innerHTML = '<div data-region="content"><iframe></iframe></div>';
  frame = document.querySelector("iframe") as HTMLIFrameElement;
  uninstall = installKeybindings(window);
});
afterEach(() => {
  uninstall();
  relist.run = () => undefined;
  runCommandForResult.mockClear();
  leaveSubagent.mockClear();
  useCommandsStore.setState({ commands: [], contextKey: null });
  document.body.innerHTML = "";
  resetLayout();
  vi.useRealTimers();
});

describe("a key from a page on a list for an older context", () => {
  it("does not run a command that answers for the user, which the re-list binds to it", async () => {
    stale([], [cmd("x.approve", ["cmd+e"], { answersForUser: true })]);
    fromPage(E, true);
    await settled();
    expect(runCommandForResult).not.toHaveBeenCalled();
  });

  it("runs any other command the re-list binds to it, when the window saw it pressed", async () => {
    stale([], [cmd("x.ordinary", ["cmd+e"])]);
    fromPage(E, true);
    await vi.waitFor(() => {
      expect(runCommandForResult).toHaveBeenCalledWith("x.ordinary", {}, expect.anything());
    });
  });

  it("Escape no one saw pressed runs only what a page's Escape may: not another command the re-list binds to it", async () => {
    stale([cmd("x.dismiss", ["escape"], { available: false })], [cmd("x.dismiss", ["escape"])]);
    fromPage(ESCAPE, false);
    await settled();
    expect(runCommandForResult).not.toHaveBeenCalled();
  });

  it("Escape no one saw pressed still backs out of a subagent's view once the re-list has it", async () => {
    stale([cmd("thread.agent.up", ["escape"], { available: false })], [cmd("thread.agent.up", ["escape"])]);
    fromPage(ESCAPE, false);
    await vi.waitFor(() => {
      expect(leaveSubagent).toHaveBeenCalledOnce();
    });
  });
});

it("a chord no command has, which a listener of the shell takes (⌘L), still reaches it from a page", async () => {
  useCommandsStore.setState({ commands: [], contextKey: contextKey(getUiContext()) });
  const heard: boolean[] = [];
  const listen = (e: KeyboardEvent) => { if (e.metaKey && e.key === "l") heard.push(e.defaultPrevented); };
  window.addEventListener("keydown", listen, { capture: true });
  fromPage(L, true);
  window.removeEventListener("keydown", listen, { capture: true });
  await settled();
  expect(heard).toEqual([false]);
  expect(runCommandForResult).not.toHaveBeenCalled();
});

it("only the shell's own replay is a key from a page, and what it says it came from stays as it was made", () => {
  const origin = { paneId: "p-1", vouched: false };
  const replayed = pageKeyEvent(E, origin);
  origin.vouched = true;
  expect(pageKeyOf(replayed)).toEqual({ paneId: "p-1", vouched: false });
  // The same key made anywhere else is no page's: it is the user's, and none can be made a page's after.
  expect(pageKeyOf(new KeyboardEvent("keydown", { ...E, bubbles: true, cancelable: true }))).toBeUndefined();
});
