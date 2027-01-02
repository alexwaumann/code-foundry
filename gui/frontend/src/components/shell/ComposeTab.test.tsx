// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { draftKey } from "@/lib/compose";
import { getDraft, updateDraft, useComposeStore } from "@/stores/compose";
import type { TabEntry } from "@/stores/layout";
import { useViewsStore } from "@/stores/views";

const { fillComposer, dropPickParams } = vi.hoisted(() => ({ fillComposer: vi.fn(() => Promise.resolve()), dropPickParams: vi.fn(() => Promise.resolve()) }));
vi.mock("@/shell/composerDrafts", async (orig) => ({ ...(await orig<typeof import("@/shell/composerDrafts")>()), fillComposer, dropPickParams }));
vi.mock("@/components/compose/Composer", () => ({ Composer: () => null }));

const { ComposeTab } = await import("./ComposeTab");

/**
 * composer.open's text and files (the tab's `text` and `attachments` params) and the settings sheet: the sheet keeps the
 * keyboard while it is up, so the text waits for it to close and comes in with the keyboard
 * (the prompt's side: compose/ComposerMountFocus.test.tsx).
 */

const ASK = "Make a color theme for Code Foundry and apply it: ";
const tab: TabEntry = { id: "t-c", kind: "compose", thread: "", key: "compose", params: { noProject: "1", text: ASK }, title: "", name: "", preview: false, paneId: "p-1" };

beforeEach(() => {
  fillComposer.mockClear();
  dropPickParams.mockClear();
  useComposeStore.setState({ drafts: {} });
  useViewsStore.setState({ settingsOpen: false, themesOpen: false });
});

afterEach(cleanup);

describe("composer.open's text", () => {
  it("fills the composer in at once with no sheet up", () => {
    render(<ComposeTab tab={tab} />);
    expect(fillComposer).toHaveBeenCalledWith("t-c", ASK, [], {});
  });

  it("its files come in with it, read from the tab's attachments param", () => {
    render(<ComposeTab tab={{ ...tab, params: { attachments: JSON.stringify([{ path: "/att/1-a.png", name: "a.png" }]) } }} />);
    expect(fillComposer).toHaveBeenCalledWith("t-c", "", [{ path: "/att/1-a.png", name: "a.png" }], {});
  });

  it("waits while the settings sheet is up (Ask the model), and comes in as it closes", () => {
    useViewsStore.setState({ themesOpen: true });
    render(<ComposeTab tab={tab} />);
    expect(fillComposer).not.toHaveBeenCalled();
    act(() => {
      useViewsStore.setState({ themesOpen: false });
    });
    expect(fillComposer).toHaveBeenCalledTimes(1);
    expect(fillComposer).toHaveBeenCalledWith("t-c", ASK, [], {});
  });
});

/**
 * composer.open's checkout (the tab's `worktree` param): the composer's pick, as the checkout's
 * New thread here picks it, unless the user made one there and did not choose this one
 * (`worktreeChosen`). Without text the params then go, so that it is taken once.
 */
describe("composer.open's worktree", () => {
  const fix = "/Users/u/web-fix";
  const picked = (params: Record<string, string>) => {
    render(<ComposeTab tab={{ ...tab, params: { project: "pj-1", ...params } }} />);
    return getDraft("pj-1").worktree;
  };

  it("is the pick of a composer that has none, and its params go", () => {
    expect(picked({ worktree: fix })).toEqual({ kind: "existing", path: fix });
    expect(dropPickParams).toHaveBeenCalledWith("t-c");
    expect(fillComposer).not.toHaveBeenCalled();
  });

  it("leaves a pick the user made, unless they chose this checkout", () => {
    updateDraft("pj-1", { worktree: { kind: "new" } });
    expect(picked({ worktree: fix })).toEqual({ kind: "new" });
    expect(dropPickParams).toHaveBeenCalledWith("t-c");
    cleanup();
    expect(picked({ worktree: fix, worktreeChosen: "true" })).toEqual({ kind: "existing", path: fix });
  });

  it("starts a set the user made again from the project alone when they chose it", () => {
    updateDraft("pj-1", { projects: ["pj-1", "pj-2"], primary: "pj-2" });
    expect(picked({ worktree: fix })).toBeNull();
    expect(getDraft("pj-1").projects).toEqual(["pj-1", "pj-2"]);
    cleanup();
    picked({ worktree: fix, worktreeChosen: "true" });
    expect(getDraft("pj-1")).toMatchObject({ worktree: { kind: "existing", path: fix }, projects: null, primary: null });
  });

  it("comes with the text into the new draft, which takes the user's pick if it stays", () => {
    render(<ComposeTab tab={{ ...tab, params: { project: "pj-1", text: "Fix it", worktree: fix } }} />);
    expect(fillComposer).toHaveBeenCalledWith("t-c", "Fix it", [], expect.objectContaining({ worktree: { kind: "existing", path: fix } }));
    cleanup();
    fillComposer.mockClear();
    updateDraft("pj-1", { worktree: { kind: "branch", name: "mine" } });
    render(<ComposeTab tab={{ ...tab, params: { project: "pj-1", text: "Fix it", worktree: fix } }} />);
    expect(fillComposer).toHaveBeenCalledWith("t-c", "Fix it", [], expect.objectContaining({ worktree: { kind: "branch", name: "mine" } }));
    expect(dropPickParams).not.toHaveBeenCalled();
  });
});

/**
 * composer.open's start in a workspace (the tab's `primary` param: a member or "workspace"): the
 * composer's pick, in the new draft with the text, else in the workspace's composer, and its param
 * then goes.
 */
describe("composer.open's primary", () => {
  it("comes with the text into the new draft", () => {
    render(<ComposeTab tab={{ ...tab, params: { workspace: "ws-1", text: "Edit it: ", primary: "workspace" } }} />);
    expect(fillComposer).toHaveBeenCalledWith("t-c", "Edit it: ", [], { primary: "workspace" });
    expect(dropPickParams).not.toHaveBeenCalled();
  });

  it("without text is the workspace composer's pick, and its param goes", () => {
    render(<ComposeTab tab={{ ...tab, params: { workspace: "ws-1", primary: "pj-2" } }} />);
    expect(getDraft(draftKey({ kind: "workspace", workspaceId: "ws-1" })).primary).toBe("pj-2");
    expect(dropPickParams).toHaveBeenCalledWith("t-c");
    expect(fillComposer).not.toHaveBeenCalled();
  });
});
