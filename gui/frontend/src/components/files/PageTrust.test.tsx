import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PageAccessView, PageKeys } from "@/api/page";
import { ShellPaneContext } from "@/shell/paneContext";
import { applyPageEvent, pageAnswered, usePageAnswers } from "@/stores/pageAnswers";
import { PageTrust as TrustControl } from "./PageTrust";

function PageTrust({ access }: { access: PageAccessView | null }) {
  return <TrustControl access={access} filePath="/alias.html" />;
}

vi.mock("@/stores/fileStamps", () => ({ fileWatcher: { watch: () => () => {}, check: () => {} } }));

const { get, run, remove } = vi.hoisted(() => ({ get: vi.fn(), run: vi.fn(), remove: vi.fn() }));
vi.mock("@/api/pageCredential", () => ({ removeArtifactCredential: remove }));
vi.mock("@/api/page", async (orig) => ({ ...(await orig<typeof import("@/api/page")>()), getPageKeys: get }));
vi.mock("@/stores/commands", async (orig) => ({
  ...(await orig<typeof import("@/stores/commands")>()),
  runCommandForResult: run,
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { resolve, promise };
}

const access: PageAccessView = {
  path: "/Users/me/board.html", trusted: true, trustRevision: "r1", artifactId: "a1", documentId: "d1", ownerThread: "s-1",
  ownerSource: "written", owners: [], unavailableReason: "",
};
const keys = (revision: string, ...names: string[]): PageKeys => ({ revision, keys: names.map((key) => ({ key, service: "" })) });
const open = () => { fireEvent.click(screen.getByRole("button", { name: "Page trust" })); };

afterEach(() => {
  cleanup();
  usePageAnswers.setState({ byPath: {}, byThread: {}, all: 0 });
  get.mockReset();
  run.mockReset();
  remove.mockReset();
});

describe("a page's trust in the host", () => {
  it("trusts a page with a separate confirmation that an edit leaves open, and drops a stale question", async () => {
    const file: PageAccessView = { ...access, trusted: false, artifactId: "", documentId: "", trustRevision: "first" };
    const view = render(<PageTrust access={file} />);
    fireEvent.click(screen.getByTestId("page-trust"));
    expect(screen.getByText("~/board.html")).toBeTruthy();
    expect(run).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Cancel"));
    expect(run).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("page-trust"));
    expect(screen.getByText(/stays trusted after any change/)).toBeTruthy();
    view.rerender(<PageTrust access={{ ...file }} />);
    expect(screen.getByText("Trust page")).toBeTruthy();
    view.rerender(<PageTrust access={{ ...file, trustRevision: "next", trustHistory: "restore" }} />);
    expect(screen.queryByText("Trust page")).toBeNull();
    fireEvent.click(screen.getByTestId("page-trust"));
    expect(screen.getByText(/restore its saved keys/)).toBeTruthy();
    run.mockResolvedValue(null);
    fireEvent.click(screen.getByText("Trust page"));
    await screen.findByRole("alert");
    expect(run).toHaveBeenCalledExactlyOnceWith("page.trust.set", { path: access.path, revision: "next", action: "trust" }, { inView: true });
    expect(get).not.toHaveBeenCalled();
    expect(usePageAnswers.getState().byPath[access.path]).toBe(1);
  });

  it.each([
    ["the user trusted", true, "Trusted by you"],
    ["a thread created", false, "Created by a thread"],
  ])("stops trusting a page %s, after a confirmation", async (_name, trustedByUser, origin) => {
    get.mockResolvedValue(keys("r1"));
    run.mockResolvedValue({});
    render(<PageTrust access={{ ...access, ...(trustedByUser && { trustedByUser }) }} />);
    open();
    expect(screen.getByText("board.html")).toBeTruthy();
    expect(screen.getByText(origin)).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
    fireEvent.click(screen.getByText("Stop trusting"));
    expect(run).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Return to sandbox"));
    await waitFor(() => { expect(screen.queryByTestId("page-trust-panel")).toBeNull(); });
    expect(run).toHaveBeenCalledExactlyOnceWith("page.trust.set", { path: access.path, revision: "r1", action: "untrust" }, { inView: true });
  });

  it("stays open, the question with it, when the file is edited", () => {
    get.mockResolvedValue(keys("r1"));
    const { rerender } = render(<PageTrust access={access} />);
    open();
    fireEvent.click(screen.getByText("Stop trusting"));
    rerender(<PageTrust access={{ ...access, documentId: "d2" }} />);
    expect(screen.getByText("Return to sandbox")).toBeTruthy();
    expect(run).not.toHaveBeenCalled();
  });

  it("offers an untrusted page only trust, whoever owns it, and nothing for a file that is no page", () => {
    const { rerender } = render(<PageTrust access={{ ...access, trusted: false, artifactId: "" }} />);
    expect(screen.getByTestId("page-trust")).toBeTruthy();
    expect(screen.queryByTestId("page-trusted")).toBeNull();
    for (const none of [null, { ...access, path: "", unavailableReason: "outside your home folder" }]) {
      rerender(<PageTrust access={none} />);
      expect(screen.queryByRole("button")).toBeNull();
    }
    expect(get).not.toHaveBeenCalled();
  });

  it("closes, forgetting a half-confirmed removal, when another tab opens without a pointer event", async () => {
    get.mockResolvedValue({ revision: "r1", keys: [{ key: "key", service: "https://api.test" }] });
    const tab = (background: boolean) => (
      <ShellPaneContext.Provider value={{ paneId: "pane", tabId: "tracker", focused: !background, background }}>
        <PageTrust access={access} />
      </ShellPaneContext.Provider>
    );
    const { rerender } = render(tab(false));
    open();
    expect(await screen.findByText("JSON access to https://api.test")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove key" }));
    rerender(tab(true));
    expect(screen.queryByTestId("page-trust-panel")).toBeNull();
    rerender(tab(false));
    expect(screen.queryByTestId("page-trust-panel")).toBeNull();
    expect(remove).not.toHaveBeenCalled();
  });

  it("warns when the key is unlinked but Keychain cleanup is pending", async () => {
    get.mockResolvedValueOnce(keys("r1", "token")).mockResolvedValue(keys("r2"));
    remove.mockResolvedValueOnce(true);
    render(<PageTrust access={access} />);
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Remove token" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm removal of token" }));
    expect((await screen.findByRole("alert")).textContent).toContain("retry Keychain cleanup");
    await waitFor(() => { expect(screen.queryByText("token")).toBeNull(); });
  });

  it("removes a saved key only after confirmation for the same revision", async () => {
    get.mockResolvedValueOnce(keys("r1", "build-token"))
      .mockResolvedValueOnce(keys("r2", "build-token"))
      .mockResolvedValue(keys("r3"));
    render(<PageTrust access={access} />);
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Remove build-token" }));
    expect(screen.getByText("Remove from Keychain?")).toBeTruthy();
    act(() => { pageAnswered(access.path); });
    await waitFor(() => { expect(screen.queryByText("Remove from Keychain?")).toBeNull(); });
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Remove build-token" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm removal of build-token" }));
    expect(remove).toHaveBeenCalledWith({ path: access.path, artifactId: "a1", documentId: "d1" }, "build-token", "r2");
    await waitFor(() => { expect(screen.queryByText("build-token")).toBeNull(); });
  });

  it("reads the keys on open, follows this file and ignores a late answer", async () => {
    const slow = deferred<PageKeys>();
    get.mockResolvedValueOnce(keys("r1", "first")).mockReturnValueOnce(slow.promise).mockResolvedValue(keys("r3", "third"));
    render(<PageTrust access={access} />);
    expect(get).not.toHaveBeenCalled();
    open();
    await screen.findByText("first");
    expect(get).toHaveBeenCalledWith({ path: access.path, artifactId: "a1" }, expect.anything(), expect.any(AbortSignal));
    act(() => { pageAnswered("/other"); });
    expect(get).toHaveBeenCalledTimes(1);
    act(() => { pageAnswered(access.path); });
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Remove first" }).disabled).toBe(true);
    act(() => { applyPageEvent({ paths: [], removedThread: "", all: true, storagePaths: [] }); });
    await screen.findByText("third");
    await act(async () => { slow.resolve(keys("r2", "second")); await slow.promise; });
    expect(screen.queryByText("second")).toBeNull();
  });

  it("closes and cancels in-flight reads when another artifact takes the path", async () => {
    const pending = deferred<PageKeys>();
    get.mockReturnValue(pending.promise);
    const { rerender } = render(<PageTrust access={access} />);
    open();
    const signal = get.mock.calls[0]?.[2] as AbortSignal;
    rerender(<PageTrust access={{ ...access, artifactId: "new" }} />);
    expect(signal.aborted).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => { pending.resolve(keys("r1", "late")); await pending.promise; });
    expect(screen.queryByText("late")).toBeNull();
  });

  it("can retry a failed read, and lists nothing for a page without keys", async () => {
    get.mockRejectedValueOnce(new Error("Offline")).mockResolvedValue(keys("r1"));
    render(<PageTrust access={access} />);
    open();
    expect((await screen.findByRole("alert")).textContent).toContain("Offline");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => { expect(screen.queryByRole("alert")).toBeNull(); });
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.getByText("Stop trusting")).toBeTruthy();
  });
});
