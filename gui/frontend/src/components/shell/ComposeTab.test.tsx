// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TabEntry } from "@/stores/layout";
import { useViewsStore } from "@/stores/views";

const fillComposer = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("@/shell/composerDrafts", async (orig) => ({ ...(await orig<typeof import("@/shell/composerDrafts")>()), fillComposer }));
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
  useViewsStore.setState({ settingsOpen: false, themesOpen: false });
});

afterEach(cleanup);

describe("composer.open's text", () => {
  it("fills the composer in at once with no sheet up", () => {
    render(<ComposeTab tab={tab} />);
    expect(fillComposer).toHaveBeenCalledWith("t-c", ASK, []);
  });

  it("its files come in with it, read from the tab's attachments param", () => {
    render(<ComposeTab tab={{ ...tab, params: { attachments: JSON.stringify([{ path: "/att/1-a.png", name: "a.png" }]) } }} />);
    expect(fillComposer).toHaveBeenCalledWith("t-c", "", [{ path: "/att/1-a.png", name: "a.png" }]);
  });

  it("waits while the settings sheet is up (Ask the model), and comes in as it closes", () => {
    useViewsStore.setState({ themesOpen: true });
    render(<ComposeTab tab={tab} />);
    expect(fillComposer).not.toHaveBeenCalled();
    act(() => {
      useViewsStore.setState({ themesOpen: false });
    });
    expect(fillComposer).toHaveBeenCalledTimes(1);
    expect(fillComposer).toHaveBeenCalledWith("t-c", ASK, []);
  });
});
