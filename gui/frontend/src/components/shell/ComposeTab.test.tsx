import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TabEntry } from "@/stores/layout";

const composerTextChanged = vi.hoisted(() => vi.fn());
vi.mock("@/shell/composerDrafts", async (orig) => ({ ...(await orig<typeof import("@/shell/composerDrafts")>()), composerTextChanged }));
// The composer itself is not what is tested here.
vi.mock("@/components/compose/Composer", () => ({ Composer: () => null }));

const { ComposeTab } = await import("./ComposeTab");
const { updateDraft, useComposeStore } = await import("@/stores/compose");
const { useLayoutStore } = await import("@/stores/layout");
const { insertPrompt } = await import("@/stores/promptHistory");

/**
 * A compose tab whose empty composer shows text it did not type (a heading pick in a space with
 * no pane moved it there) makes it a draft as typed text does; the No project composer's welcome
 * prefill does not. An attachment added or removed changes the draft as text does.
 */

const composeTab = (params: Record<string, string>): TabEntry => ({ id: "t-c", kind: "compose", title: "", key: "compose", params, thread: "", paneId: "p-1" }) as unknown as TabEntry;

describe("ComposeTab", () => {
  beforeEach(() => {
    composerTextChanged.mockClear();
    useComposeStore.setState({ drafts: {} });
  });
  afterEach(cleanup);

  it("hands its target's text to the draft start when it shows its empty composer (only text starts one)", () => {
    render(<ComposeTab tab={composeTab({ project: "repo-cf" })} />);
    expect(composerTextChanged).toHaveBeenCalledWith("t-c", "", "repo-cf");
  });

  it.each([
    ["a draft's tab", { project: "repo-cf", draft: "d-1" }],
    ["the No project composer", {}],
  ])("not for %s", (_what, params) => {
    render(<ComposeTab tab={composeTab(params)} />);
    expect(composerTextChanged).not.toHaveBeenCalled();
  });

  it.each([
    ["the empty composer", {}, "home:", ""],
    ["a draft's tab", { project: "repo-cf", draft: "d-1" }, "draft:d-1", "d-1"],
  ])("an attachment added or removed in %s is a change, as text is", (_what, params, key, draft) => {
    render(<ComposeTab tab={composeTab(params)} />);
    composerTextChanged.mockClear();
    const file = { id: "a1", name: "shot.png", type: "image/png", size: 1, file: null, kind: "image" as const, url: null, stagedPath: "/att/1.png", pages: null, thumb: null };
    act(() => {
      updateDraft(key, { attachments: [file] });
    });
    expect(composerTextChanged).toHaveBeenCalledTimes(1);
    expect(composerTextChanged).toHaveBeenLastCalledWith("t-c", draft, "project" in params ? params.project : "home:");
    act(() => {
      updateDraft(key, { model: "m" });
    });
    expect(composerTextChanged).toHaveBeenCalledTimes(1);
    act(() => {
      updateDraft(key, { attachments: [] });
    });
    expect(composerTextChanged).toHaveBeenCalledTimes(2);
  });

  describe("text changed outside the editor", () => {
    const prompt = { text: "Fix the flaky test", composerText: "" } as Parameters<typeof insertPrompt>[1];
    /** The window's focused tab is `tabId` (the current space's focused pane shows it). */
    const focus = (tabId: string) => {
      useLayoutStore.setState({ currentSpaceId: "sp-1", spaces: { "sp-1": { focus: "p-1" } }, panes: { "p-1": { active: tabId } }, tabs: { [tabId]: { ...composeTab({ project: "repo-cf" }), id: tabId } } } as never);
    };
    afterEach(() => {
      useLayoutStore.setState({ currentSpaceId: "", spaces: {}, panes: {}, tabs: {} } as never);
    });

    it("a draft's text changed or emptied in the store, not typed (a project switch dropping tags), is a change", () => {
      updateDraft("draft:d-1", { text: "Check @a and @b" });
      render(<ComposeTab tab={composeTab({ project: "repo-cf", draft: "d-1" })} />);
      expect(composerTextChanged).not.toHaveBeenCalled();
      act(() => {
        updateDraft("draft:d-1", { text: "Check @a" });
      });
      expect(composerTextChanged).toHaveBeenCalledTimes(1);
      expect(composerTextChanged).toHaveBeenLastCalledWith("t-c", "d-1", "repo-cf");
      act(() => {
        updateDraft("draft:d-1", { text: "" });
      });
      expect(composerTextChanged).toHaveBeenCalledTimes(2);
    });

    it("an empty composer's target text written without the user (the welcome prefill) starts no draft", () => {
      render(<ComposeTab tab={composeTab({})} />);
      act(() => {
        updateDraft("home:", { text: "Welcome to Code Foundry" });
      });
      expect(composerTextChanged).not.toHaveBeenCalled();
    });

    it("a prompt picked into the focused empty tab starts its draft, once; not into another tab's key or an unfocused tab", () => {
      focus("t-c");
      render(<ComposeTab tab={composeTab({ project: "repo-cf" })} />);
      composerTextChanged.mockClear();
      act(() => {
        insertPrompt("repo-other", prompt);
      });
      expect(composerTextChanged).not.toHaveBeenCalled();
      act(() => {
        insertPrompt("repo-cf", prompt);
      });
      expect(composerTextChanged).toHaveBeenCalledTimes(1);
      expect(composerTextChanged).toHaveBeenLastCalledWith("t-c", "", "repo-cf");
      focus("t-other");
      act(() => {
        insertPrompt("repo-cf", prompt);
      });
      expect(composerTextChanged).toHaveBeenCalledTimes(1);
    });

    it("the draft's key changing (its id arriving) calls nothing", () => {
      updateDraft("repo-cf", { text: "typed" });
      const { rerender } = render(<ComposeTab tab={composeTab({ project: "repo-cf" })} />);
      composerTextChanged.mockClear();
      act(() => {
        updateDraft("draft:d-1", { text: "typed" });
      });
      rerender(<ComposeTab tab={composeTab({ project: "repo-cf", draft: "d-1" })} />);
      expect(composerTextChanged).not.toHaveBeenCalled();
    });
  });
});
