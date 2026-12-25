// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { composeIn, seedComposer, settle } from "@/test/composerWorld";
import { SelectedComposer } from "@/test/SelectedComposer";
import { ShellPaneContext } from "@/shell/paneContext";
import { focusPane, resetLayout } from "@/stores/layout";
import { updateDraft } from "@/stores/compose";
import { useUiStore } from "@/stores/ui";
import { layoutOf, pane, row, seedLayout, space, tab } from "@/test/shellLayout";

vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
vi.mock("@/api/project", async (orig) => ({ ...(await orig<typeof import("@/api/project")>()), ...(await import("@/test/composerFakes")).projectFakes }));
vi.mock("@/api/filesystem", async (orig) => ({ ...(await orig<typeof import("@/api/filesystem")>()), ...(await import("@/test/composerFakes")).filesystemFakes }));

/**
 * The prompt takes the keyboard a frame after the composer mounts, unless a text field took it
 * within that frame: the top bar's "+" shows a new space (its composer) and opens the space's name
 * field, and whichever focused last used to win (e2e/shell-spaces.spec.ts). Text put in before
 * the frame brings it at once, so that what is typed once the text shows lands in the prompt
 * (e2e/theme-model-flow.spec.ts).
 */

let frames: FrameRequestCallback[] = [];

/** Runs the frames queued so far. */
function frame(): void {
  const run = frames;
  frames = [];
  act(() => {
    for (const cb of run) cb(performance.now());
  });
}

const inPrompt = () => document.activeElement?.closest('[data-testid="composer-prompt"]') != null;

beforeEach(() => {
  seedComposer();
  composeIn("repo-cf");
  frames = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => frames.push(cb));
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    frames[id - 1] = () => undefined;
  });
});

afterEach(() => {
  cleanup();
  resetLayout();
  vi.restoreAllMocks();
  document.body.querySelectorAll("[data-testid=other-field]").forEach((el) => {
    el.remove();
  });
});

describe("the prompt's focus on mount", () => {
  it("takes the keyboard a frame after the composer mounts", async () => {
    render(<SelectedComposer />);
    await settle();
    expect(inPrompt()).toBe(false);
    frame();
    expect(inPrompt()).toBe(true);
  });

  it("text put in before that frame brings the keyboard along at once (composer.open's)", async () => {
    render(<SelectedComposer />);
    await settle();
    expect(inPrompt()).toBe(false);
    act(() => {
      updateDraft("repo-cf", { text: "Make a color theme for Code Foundry and apply it: " });
    });
    expect(inPrompt()).toBe(true);
  });

  describe("mounted under a dialog", () => {
    let dialog: HTMLElement;
    beforeEach(() => {
      dialog = document.createElement("div");
      dialog.setAttribute("role", "dialog");
      dialog.dataset.state = "open";
      document.body.append(dialog);
    });
    afterEach(() => {
      dialog.remove();
    });

    it("the dialog keeps the keyboard, and text put in as it closes brings it to the prompt", async () => {
      render(<SelectedComposer />);
      await settle();
      frame();
      frame();
      expect(inPrompt()).toBe(false);
      act(() => {
        dialog.dataset.state = "closed";
        updateDraft("repo-cf", { text: "Make a color theme for Code Foundry and apply it: " });
      });
      expect(inPrompt()).toBe(true);
    });

    it("closed with no text: the prompt leaves the keyboard where the dialog put it, then and later", async () => {
      render(<SelectedComposer />);
      await settle();
      frame();
      dialog.dataset.state = "closed";
      frame();
      expect(inPrompt()).toBe(false);
      act(() => {
        updateDraft("repo-cf", { text: "later" });
      });
      frame();
      expect(inPrompt()).toBe(false);
    });
  });

  it("leaves it in a text field that took it within that frame", async () => {
    render(<SelectedComposer />);
    await settle();
    const field = document.createElement("input");
    field.dataset.testid = "other-field";
    document.body.append(field);
    field.focus();
    frame();
    expect(document.activeElement).toBe(field);
  });
});

/**
 * In the shell only the focused pane's composer takes the keyboard: on mount (a thread archived
 * alone in an unfocused pane, a space shown, a reload) and on a window-wide focusComposer().
 */
describe("the prompt's focus in a shell pane", () => {
  /** Two panes with a composer each; p-1 has the space's focus. */
  async function twoPanes(): Promise<void> {
    await act(async () => {
      await seedLayout(layoutOf([space(row("r", [pane("p-1", [tab("t-1", "compose")]), pane("p-2", [tab("t-2", "compose")])]), "p-1")]));
    });
  }

  function InPane({ paneId }: { paneId: string }) {
    return (
      <div data-pane={paneId}>
        <ShellPaneContext.Provider value={{ paneId, focused: paneId === "p-1" }}>
          <SelectedComposer />
        </ShellPaneContext.Provider>
      </div>
    );
  }

  const promptIn = (paneId: string) => document.activeElement?.closest(`[data-pane="${paneId}"] [data-testid="composer-prompt"]`) != null;

  it("does not take the keyboard on mount in a pane that is not focused", async () => {
    await twoPanes();
    render(<InPane paneId="p-2" />);
    await settle();
    const before = document.activeElement;
    frame();
    expect(inPrompt()).toBe(false);
    expect(document.activeElement).toBe(before);
  });

  it("takes it on mount in the focused pane", async () => {
    await twoPanes();
    render(<InPane paneId="p-1" />);
    await settle();
    frame();
    expect(promptIn("p-1")).toBe(true);
  });

  it("answers focusComposer() only in the focused pane", async () => {
    await twoPanes();
    render(
      <>
        <InPane paneId="p-1" />
        <InPane paneId="p-2" />
      </>,
    );
    await settle();
    frame();
    (document.activeElement as HTMLElement | null)?.blur();
    act(() => {
      useUiStore.getState().focusComposer();
    });
    frame();
    expect(promptIn("p-1")).toBe(true);
    expect(promptIn("p-2")).toBe(false);
  });

  it("does not pull the keyboard later when its pane gains the focus", async () => {
    await twoPanes();
    render(<InPane paneId="p-2" />);
    await settle();
    frame();
    act(() => {
      void focusPane("p-2", () => new Promise(() => undefined));
    });
    frame();
    expect(inPrompt()).toBe(false);
  });

  it.each([
    { paneId: "p-1", takes: true },
    { paneId: "p-2", takes: false },
  ])("after a failed send in $paneId the prompt takes it back: $takes", async ({ paneId, takes }) => {
    await twoPanes();
    render(<InPane paneId={paneId} />);
    await settle();
    frame();
    (document.activeElement as HTMLElement | null)?.blur();
    act(() => {
      updateDraft("repo-cf", { phase: "starting" });
    });
    act(() => {
      updateDraft("repo-cf", { phase: "idle" });
    });
    expect(promptIn(paneId)).toBe(takes);
  });
});
