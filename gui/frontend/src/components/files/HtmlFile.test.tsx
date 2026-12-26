import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FileReadView } from "@/api/files";
import { PanelKeyContext } from "@/shell/panelKeyContext";
import { ShellPaneContext } from "@/shell/paneContext";
import { canSearchFile } from "@/stores/fileFind";
import type { FileTarget } from "@/surfaces/fileTarget";
import { HtmlFile } from "./HtmlFile";

/** An HTML file's Rendered body (HtmlFile): what its header offers, and what it hands the page. */

const files = vi.hoisted(() => new Map<string, Partial<FileReadView>>());
vi.mock("@/api/files", async (orig) => ({
  ...(await orig<typeof import("@/api/files")>()),
  readFile: (base: string, path: string) => {
    const abs = path.startsWith("/") ? path : `${base}/${path}`;
    const f = files.get(abs) ?? { notFound: true };
    return Promise.resolve({ path: abs, realPath: "", mode: 0, size: 0, truncated: false, binary: false, mime: "text/html", modifiedAtMs: null, etag: "1:1", notFound: false, isDir: false, outsideHome: false, text: null, lossless: true, image: null, pdf: null, ...f });
  },
}));
const setTabParams = vi.hoisted(() => vi.fn());
vi.mock("@/shell/host", async (orig) => ({ ...(await orig<typeof import("@/shell/host")>()), setTabParams }));
// The page itself (its frame, grant, footer): e2e/page-*.spec.ts.
vi.mock("@/components/page/HtmlPreview", () => ({
  HtmlPreview: ({ path, text, page, reloads }: { path: string; text: string; page?: { title: string }; reloads: number }) => (
    <div data-testid="page" data-path={path} data-title={page?.title ?? ""} data-reloads={reloads}>
      {text}
    </div>
  ),
}));

const PAGE = "/w/out/report.html";
const target: FileTarget = { project: "", base: "/w", path: "out/report.html" };
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const view = (t: FileTarget = target) => (
  <PanelKeyContext value="thread:s-1">
    <ShellPaneContext value={{ paneId: "p", tabId: "t-1", focused: true }}>
      <HtmlFile target={t} held={null} />
    </ShellPaneContext>
  </PanelKeyContext>
);

beforeEach(() => {
  setTabParams.mockReset();
  files.clear();
  files.set(PAGE, { text: "<p>report</p>", size: 13 });
});
afterEach(() => {
  cleanup();
});

describe("an HTML file shown Rendered", () => {
  it("draws the page under the file's header, its thread's page with its title", async () => {
    render(view({ ...target, page: { title: "Report" } }));
    await tick();
    expect(screen.getByTestId("page").dataset).toMatchObject({ path: PAGE, title: "Report", reloads: "0" });
    expect(screen.getByTestId("page").textContent).toBe("<p>report</p>");
    expect(screen.getByTestId("file-header-name").textContent).toBe("report.html");
  });

  it("Source in the switch hands this tab to its view, and nothing to search here", async () => {
    render(view());
    await tick();
    expect(canSearchFile()).toBe(false);
    fireEvent.click(screen.getByRole("radio", { name: "Source" }));
    expect(setTabParams).toHaveBeenCalledWith("thread:s-1", "files?path=%2Fw%2Fout%2Freport.html", expect.any(Function));
    const picked = setTabParams.mock.calls[0]?.[2] as (p: Record<string, string>) => Record<string, string>;
    expect(picked({ path: PAGE, edit: "1" })).toEqual({ path: PAGE, edit: "1", look: "source" });
  });

  it("the pencil opens the tab to edit, which its view does; none for a file the tab cannot edit", async () => {
    const tab = render(view());
    await tick();
    fireEvent.click(screen.getByTestId("file-edit"));
    expect(setTabParams).toHaveBeenCalledWith("thread:s-1", "files?path=%2Fw%2Fout%2Freport.html", expect.any(Function));
    const opened = setTabParams.mock.calls[0]?.[2] as (p: Record<string, string>) => Record<string, string>;
    expect(opened({ path: PAGE })).toEqual({ path: PAGE, edit: "1" });
    tab.unmount();
    render(
      <PanelKeyContext value="thread:s-1">
        <HtmlFile target={target} held="Opened for a thread with no worktree yet." />
      </PanelKeyContext>,
    );
    await tick();
    expect(screen.getByTestId("file-held")).toBeTruthy();
    expect(screen.queryByTestId("file-edit")).toBeNull();
  });

  it("Refresh loads the page again, also when the file did not change", async () => {
    render(view());
    await tick();
    fireEvent.click(screen.getByTestId("file-refresh"));
    await tick();
    expect(screen.getByTestId("page").dataset.reloads).toBe("1");
  });

  it("a file with no text has no Source to switch to", async () => {
    files.set(PAGE, { text: null, binary: true, size: 4 });
    render(view());
    await tick();
    expect(screen.getByTestId("page")).toBeTruthy();
    expect(screen.queryByTestId("file-mode")).toBeNull();
  });

  it("a file that is not there says so, and Retry reads again", async () => {
    files.delete(PAGE);
    render(view());
    await tick();
    expect(screen.getByTestId("file-not-found").textContent).toContain("File not found");
    files.set(PAGE, { text: "<p>back</p>" });
    fireEvent.click(screen.getByTestId("file-retry"));
    await tick();
    expect(screen.getByTestId("page").textContent).toBe("<p>back</p>");
  });
});
