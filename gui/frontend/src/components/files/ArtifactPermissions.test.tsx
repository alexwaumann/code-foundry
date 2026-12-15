import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ArtifactReview } from "@/api/artifactPermissions";
import type { PageAccessView } from "@/api/page";
import { ShellPaneContext } from "@/shell/paneContext";
import { applyPageEvent, pageAnswered, usePageAnswers } from "@/stores/pageAnswers";
import { ArtifactPermissions as PermissionsControl } from "./ArtifactPermissions";

function ArtifactPermissions({ access }: { access: PageAccessView | null }) {
  return <PermissionsControl access={access} filePath="/alias.html" />;
}

vi.mock("@/stores/fileStamps", () => ({ fileWatcher: { watch: () => () => {}, check: () => {} } }));

const { get, run, remove } = vi.hoisted(() => ({ get: vi.fn(), run: vi.fn(), remove: vi.fn() }));
vi.mock("@/api/pageCredential", () => ({ removeArtifactCredential: remove }));
vi.mock("@/api/artifactPermissions", () => ({ getArtifactReview: get }));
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
  path: "/Users/me/board.html", artifactId: "a1", documentId: "d1", consent: "owned", answer: "not-asked", ownerThread: "s-1",
  ownerSource: "written", owners: [], storagePerFile: true, unavailableReason: "",
};
function review(revision: string, allowed = true): ArtifactReview {
  return { path: access.path, artifactId: "a1", documentId: "d1", revision, groups: [
    { name: "pr.read", description: "read pull requests", decision: allowed ? "allow" : "deny" },
    { name: "background.active", description: "keep tabs active", decision: "deny" },
  ] };
}
const open = () => { fireEvent.click(screen.getByRole("button", { name: "Permissions" })); };
const read = () => screen.getByRole("switch", { name: "Read pull requests" });

afterEach(() => {
  cleanup();
  usePageAnswers.setState({ byPath: {}, byThread: {}, all: 0 });
  get.mockReset();
  run.mockReset();
  remove.mockReset();
});

describe("artifact permissions in the host", () => {
  it("trusts a page with a separate confirmation that an edit leaves open, and drops a stale review", async () => {
    const file: PageAccessView = { ...access, artifactId: "", documentId: "", trustState: "sandbox", trustRevision: "first" };
    const view = render(<ArtifactPermissions access={file} />);
    fireEvent.click(screen.getByTestId("page-trust"));
    expect(screen.getByText("~/board.html")).toBeTruthy();
    expect(run).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Cancel"));
    expect(run).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("page-trust"));
    expect(screen.getByText(/stays trusted after any change/).textContent).toContain("requires separate approval");
    view.rerender(<ArtifactPermissions access={{ ...file }} />);
    expect(screen.getByText("Trust page")).toBeTruthy();
    view.rerender(<ArtifactPermissions access={{ ...file, trustRevision: "next", trustHistory: "restore" }} />);
    expect(screen.queryByText("Trust page")).toBeNull();
    fireEvent.click(screen.getByTestId("page-trust"));
    expect(screen.getByText(/restore its saved permissions/)).toBeTruthy();
    run.mockResolvedValue(null);
    fireEvent.click(screen.getByText("Trust page"));
    await screen.findByRole("alert");
    expect(run).toHaveBeenCalledExactlyOnceWith("page.trust.set", { path: access.path, revision: "next", action: "trust" }, { inView: true });
    expect(get).not.toHaveBeenCalled();
    expect(usePageAnswers.getState().byPath[access.path]).toBe(1);
  });

  it("withdraws trust from the Permissions panel and never offers bridge access to SDK files", async () => {
    const manual: PageAccessView = { ...access, trustState: "manual", trustRevision: "reviewed", artifactSdk: true };
    get.mockResolvedValue(review("reviewed"));
    run.mockResolvedValue({});
    render(<ArtifactPermissions access={manual} />);
    open();
    await screen.findByRole("switch", { name: "Read pull requests" });
    expect(screen.queryByText("Code Foundry bridge")).toBeNull();
    fireEvent.click(screen.getByText("Stop trusting"));
    expect(run).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Return to sandbox"));
    await waitFor(() => { expect(screen.queryByTestId("artifact-permissions-panel")).toBeNull(); });
    expect(run).toHaveBeenCalledExactlyOnceWith("page.trust.set", { path: access.path, revision: "reviewed", action: "untrust" }, { inView: true });
  });

  it("stops trusting a page a thread created, which has no bridge answer of its own", async () => {
    get.mockResolvedValue(review("r1"));
    run.mockResolvedValue({});
    render(<ArtifactPermissions access={{ ...access, trustRevision: "r1" }} />);
    open();
    await screen.findByRole("switch", { name: "Read pull requests" });
    expect(screen.queryByText("Code Foundry bridge")).toBeNull();
    expect(screen.queryByText("Trusted by you")).toBeNull();
    fireEvent.click(screen.getByText("Stop trusting"));
    fireEvent.click(screen.getByText("Return to sandbox"));
    await waitFor(() => { expect(screen.queryByTestId("artifact-permissions-panel")).toBeNull(); });
    expect(run).toHaveBeenCalledExactlyOnceWith("page.trust.set", { path: access.path, revision: "r1", action: "untrust" }, { inView: true });
  });

  it("stays open and reads the same answers again when the file is edited", async () => {
    get.mockResolvedValue(review("r1"));
    const { rerender } = render(<ArtifactPermissions access={{ ...access, trustRevision: "r1" }} />);
    open();
    await screen.findByRole("switch", { name: "Read pull requests" });
    fireEvent.click(screen.getByText("Stop trusting"));
    rerender(<ArtifactPermissions access={{ ...access, trustRevision: "r1", documentId: "d2" }} />);
    await waitFor(() => { expect(get).toHaveBeenLastCalledWith({ path: access.path, artifactId: "a1", documentId: "d2" }, expect.anything(), expect.any(AbortSignal)); });
    expect(screen.getByText("Return to sandbox")).toBeTruthy();
    await waitFor(() => { expect(read().getAttribute("aria-disabled")).toBe("false"); });
    expect(run).not.toHaveBeenCalled();
  });

  it("never treats bridge approval or thread ownership as verification", () => {
    const { rerender } = render(<ArtifactPermissions access={null} />);
    for (const consent of ["allowed","owned","refused"] as const) {
      rerender(<ArtifactPermissions access={{ ...access, consent, artifactId: "" }} />);
      expect(screen.queryByTestId("artifact-permissions")).toBeNull();
    }
    expect(get).not.toHaveBeenCalled();
  });

  it("dismisses a connected service review when another tab opens without a pointer event", async () => {
    get.mockResolvedValue({ ...review("r1"), credentialKeys: ["key"], credentialServices: { key: "https://api.test" } });
    const tab = (background: boolean) => (
      <ShellPaneContext.Provider value={{ paneId: "pane", tabId: "tracker", focused: !background, background }}>
        <ArtifactPermissions access={access} />
      </ShellPaneContext.Provider>
    );
    const { rerender } = render(tab(false));
    open();
    expect(await screen.findByText("JSON access to https://api.test")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove key" }));
    rerender(tab(true));
    expect(screen.queryByTestId("artifact-permissions-panel")).toBeNull();
    rerender(tab(false));
    expect(screen.queryByTestId("artifact-permissions-panel")).toBeNull();
    expect(remove).not.toHaveBeenCalled();
  });

  it("warns when the key is unlinked but Keychain cleanup is pending", async () => {
    get.mockResolvedValueOnce({ ...review("r1"), credentialKeys: ["token"] }).mockResolvedValue(review("r2"));
    remove.mockResolvedValueOnce(true);
    render(<ArtifactPermissions access={access} />);
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Remove token" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm removal of token" }));
    expect((await screen.findByRole("alert")).textContent).toContain("retry Keychain cleanup");
    await waitFor(() => { expect(screen.queryByText("token")).toBeNull(); });
  });

  it("removes a saved key only after confirmation for the same revision", async () => {
    get.mockResolvedValueOnce({ ...review("r1"), credentialKeys: ["build-token"] })
      .mockResolvedValueOnce({ ...review("r2"), credentialKeys: ["build-token"] })
      .mockResolvedValue(review("r3"));
    render(<ArtifactPermissions access={access} />);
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

  it("reads on open and records only the selected group with the reviewed identity and revision", async () => {
    get.mockResolvedValueOnce(review("r1")).mockResolvedValueOnce(review("r2",false)).mockResolvedValue(review("r3"));
    run.mockResolvedValue({ message: "", resultJson: "" });
    render(<ArtifactPermissions access={access} />);
    expect(get).not.toHaveBeenCalled();
    open();
    expect(await screen.findByText("board.html")).toBeTruthy();
    await screen.findByRole("switch", { name: "Read pull requests" });
    expect(get).toHaveBeenCalledWith({ path: access.path, artifactId: "a1", documentId: "d1" }, expect.anything(), expect.any(AbortSignal));
    expect(read().getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("switch", { name: "Keep active while open" }).getAttribute("aria-checked")).toBe("false");
    fireEvent.click(read());
    await waitFor(() => { expect(read().getAttribute("aria-checked")).toBe("false"); });
    expect(run).toHaveBeenCalledWith("page.permissions.set", {
      path: access.path, artifact: "a1", revision: "r1", deny: "pr.read",
    }, expect.objectContaining({ inView: true }));
    fireEvent.click(read());
    await waitFor(() => { expect(read().getAttribute("aria-checked")).toBe("true"); });
    expect(run).toHaveBeenLastCalledWith("page.permissions.set", {
      path: access.path, artifact: "a1", revision: "r2", allow: "pr.read",
    }, expect.anything());
  });

  it("keeps old answers until a save completes, ignores repeated clicks and never retries a rejected decision", async () => {
    const result = deferred<null>();
    get.mockResolvedValueOnce(review("r1")).mockResolvedValue(review("r2"));
    run.mockReturnValue(result.promise);
    render(<ArtifactPermissions access={access} />);
    open();
    fireEvent.click(await screen.findByRole("switch", { name: "Read pull requests" }));
    expect(read().getAttribute("aria-checked")).toBe("true");
    fireEvent.click(read());
    await act(async () => { result.resolve(null); await result.promise; });
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(get).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenCalledTimes(1);
    expect(read().getAttribute("aria-checked")).toBe("true");
  });

  it("follows this file and reconnects, ignoring late answers and disallowing changes during refresh", async () => {
    const slow = deferred<ArtifactReview>();
    get.mockResolvedValueOnce(review("r1")).mockReturnValueOnce(slow.promise).mockResolvedValue(review("r3", false));
    render(<ArtifactPermissions access={access} />);
    open();
    await screen.findByRole("switch", { name: "Read pull requests" });
    act(() => { pageAnswered("/other"); });
    expect(get).toHaveBeenCalledTimes(1);
    act(() => { pageAnswered(access.path); });
    expect(read().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(read());
    expect(run).not.toHaveBeenCalled();
    act(() => { applyPageEvent({ paths: [], removedThread: "", all: true, storagePaths: [] }); });
    await waitFor(() => { expect(read().getAttribute("aria-checked")).toBe("false"); });
    await act(async () => { slow.resolve(review("r2")); await slow.promise; });
    expect(read().getAttribute("aria-checked")).toBe("false");
  });

  it("closes and cancels in-flight reads when another artifact takes the path", async () => {
    const pending = deferred<ArtifactReview>();
    get.mockReturnValue(pending.promise);
    const { rerender } = render(<ArtifactPermissions access={access} />);
    open();
    const signal = get.mock.calls[0]?.[2] as AbortSignal;
    rerender(<ArtifactPermissions access={{ ...access, artifactId: "new" }} />);
    expect(signal.aborted).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => { pending.resolve(review("r1")); await pending.promise; });
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("can retry a failed review and shows an empty state without offering unrequested groups", async () => {
    get.mockRejectedValueOnce(new Error("Offline")).mockResolvedValue({ ...review("r1"), groups: [] });
    render(<ArtifactPermissions access={access} />);
    open();
    expect((await screen.findByRole("alert")).textContent).toContain("Offline");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No permissions saved for this artifact.")).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
  });
});
