import { beforeEach, describe, expect, it, vi } from "vitest";
import { emptyEntry, usePluginSurfacesStore, watchKeyOf } from "./pluginSurfaces";
import { showFile, showFileAgain, useFileShowsStore } from "./fileShows";

const runCommandForResult = vi.hoisted(() => vi.fn());
vi.mock("./commands", async (orig) => ({ ...(await orig<typeof import("./commands")>()), runCommandForResult }));

/** The view of a tab that waits for its file to be shown (SurfaceEntry.notShown), or not. */
function watching(tabId: string, notShown: boolean) {
  const key = watchKeyOf("file/plugin.reader.file//file:/h/.npmrc", tabId);
  usePluginSurfacesStore.setState((s) => ({ watches: { ...s.watches, [key]: { ...emptyEntry({ plugin: "reader", surface: "file" }), notShown } } }));
}

beforeEach(() => {
  runCommandForResult.mockReset().mockResolvedValue({ message: "shown" });
  useFileShowsStore.setState({ shown: {} });
  usePluginSurfacesStore.setState({ watches: {}, pending: {} });
});

describe("showFile", () => {
  it("asks the daemon for the tab, and opens its view again only once it said yes", async () => {
    expect(await showFile("t-1", "/h/.npmrc")).toBe(true);
    expect(runCommandForResult).toHaveBeenCalledWith("file.show", { tab: "t-1", path: "/h/.npmrc" }, { quiet: true });
    runCommandForResult.mockResolvedValue(null);
    expect(await showFile("t-1", "/h/.npmrc")).toBe(false);
    expect(useFileShowsStore.getState().shown).toEqual({ "t-1": 1 });
  });
});

describe("showFileAgain", () => {
  it("shows the file of a tab whose view waits for it, and says nothing of a refusal", async () => {
    watching("t-1", true);
    watching("t-2", false);
    showFileAgain("t-2", "/h/.npmrc");
    showFileAgain("t-3", "/h/.npmrc");
    expect(runCommandForResult).not.toHaveBeenCalled();
    showFileAgain("t-1", "/h/.npmrc");
    await vi.waitFor(() => { expect(useFileShowsStore.getState().shown).toEqual({ "t-1": 1 }); });
    const [, , opts] = runCommandForResult.mock.calls[0] as [string, object, { expected: (err: unknown) => boolean }];
    expect(opts.expected(new Error("no"))).toBe(true);
  });
});
