import { beforeEach, describe, expect, it, vi } from "vitest";
import { answeredToast, notifyLinkAction, showingPage } from "./notifyLinks";
import { useViewsStore } from "./views";

const theme = vi.hoisted(() => ({ edit: vi.fn<(id: string) => Promise<boolean>>(), undo: vi.fn<(target: string) => void>() }));
vi.mock("./themeCards", () => ({ undoFromLink: theme.undo }));
vi.mock("./themePicker", async (orig) => ({ ...(await orig<typeof import("./themePicker")>()), editTheme: theme.edit }));
const open = vi.hoisted(() => vi.fn<(id: string) => void>());
vi.mock("./openThread", () => ({ openThread: open }));
const run = vi.hoisted(() => vi.fn<(name: string, args: Record<string, string>) => Promise<null>>());
vi.mock("./commands", () => ({ runCommandForResult: run }));

describe("notifyLinkAction", () => {
  beforeEach(() => {
    useViewsStore.setState({ settingsOpen: false, settingsPage: "general", usageOpen: false, themesOpen: true, helpOpen: true });
  });

  it("settings:<page> opens that Settings page over the others", () => {
    notifyLinkAction("settings:memory")?.();
    expect(useViewsStore.getState()).toMatchObject({ settingsOpen: true, settingsPage: "memory", themesOpen: false, helpOpen: false });
  });

  it.each(["", "settings", "settings:", ":memory", "elsewhere:memory"])("%j is not a link", (link) => {
    expect(notifyLinkAction(link)).toBeNull();
  });

  it("theme-edit:<id> edits the theme; theme-undo:<…> is the card's Undo", () => {
    theme.edit.mockResolvedValue(true);
    notifyLinkAction("theme-edit:ocean-dusk")?.();
    expect(theme.edit).toHaveBeenCalledWith("ocean-dusk");
    notifyLinkAction("theme-undo:dark:ocean-dusk:catppuccin-mocha")?.();
    expect(theme.undo).toHaveBeenCalledWith("dark:ocean-dusk:catppuccin-mocha");
    // The old link kind is gone.
    expect(notifyLinkAction("theme-set:dark:nord")).toBeNull();
  });

  it("thread:<id> opens the thread as the user's click does", () => {
    const act = notifyLinkAction("thread:s-0123456789ab");
    expect(open).not.toHaveBeenCalled();
    act?.();
    expect(open).toHaveBeenCalledWith("s-0123456789ab");
  });
});

describe("answeredToast", () => {
  beforeEach(() => {
    run.mockReset().mockResolvedValue(null);
  });

  it("a page's button tells its post pressed, and the close that follows tells it nothing more", () => {
    const toast = answeredToast("answer:toast-1");
    expect(toast?.id).toBe("toast-1");
    notifyLinkAction("answer:toast-1")?.();
    toast?.onClose();
    expect(run.mock.calls).toEqual([["notification.toast.answer", { toast: "toast-1", answer: "pressed" }, expect.anything()]]);
  });

  it("a toast that goes without a press tells its post closed", () => {
    answeredToast("answer:toast-2")?.onClose();
    expect(run.mock.calls).toEqual([["notification.toast.answer", { toast: "toast-2", answer: "closed" }, expect.anything()]]);
  });

  it.each(["thread:s-1", "answer:", "settings:memory"])("%j is no page's button", (link) => {
    expect(answeredToast(link)).toBeNull();
  });
});

describe("showingPage", () => {
  it("knows the Themes page; any other page never shows", () => {
    useViewsStore.setState({ themesOpen: true });
    expect(showingPage("themes")).toBe(true);
    useViewsStore.setState({ themesOpen: false });
    expect(showingPage("themes")).toBe(false);
    expect(showingPage("elsewhere")).toBe(false);
  });
});
