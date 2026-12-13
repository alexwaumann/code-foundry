import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StreamingMarkdown, ThreadMarkdown } from "./Code";
import { plainText } from "./cite/citeDom";
import { ThreadContext } from "./context";

const check = vi.hoisted(() => vi.fn<(paths: string[]) => Promise<string[]>>());
vi.mock("@/api/files", () => ({ viewableFiles: async (paths: string[]) => ({ paths: await check(paths), missing: [] }) }));

afterEach(() => {
  cleanup();
  check.mockReset();
});

function reply(text: string, cwd: string, streaming = false) {
  return (
    <ThreadContext.Provider value={{ threadId: "test", cwd }}>
      {streaming ? <StreamingMarkdown text={text} threadId="test" /> : <ThreadMarkdown>{text}</ThreadMarkdown>}
    </ThreadContext.Provider>
  );
}

function deferredPaths() {
  let resolve: (paths: string[]) => void = () => {};
  const promise = new Promise<string[]>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("verified path chips", () => {
  it("batches unique targets, keeps missing paths in their original markup and reuses results", async () => {
    const pending = deferredPaths();
    check.mockReturnValue(pending.promise);
    const body = "See src/a.ts:2 and `./src/a.ts:3`, `absent.pdf`, [plans](plan.md), /api/v1/users, docs/ and ./app.zip.";
    const view = render(reply(body, "/a"));
    await waitFor(() => { expect(check).toHaveBeenCalledWith(["/a/src/a.ts", "/a/absent.pdf", "/a/plan.md"]); });
    expect(screen.queryByTestId("path-chip")).toBeNull();
    await act(async () => { pending.resolve(["/a/src/a.ts"]); await pending.promise; });
    expect(screen.getAllByTestId("path-chip").map((el) => el.textContent)).toEqual(["a.ts:2", "a.ts:3"]);
    expect(screen.getByText("absent.pdf").tagName).toBe("CODE");
    expect(screen.getByText("plan.md").closest("a")).toBeNull();
    expect(plainText(view.container).text).toBe("See src/a.ts:2 and ./src/a.ts:3, absent.pdf, plan.md, /api/v1/users, docs/ and ./app.zip.");
    view.unmount();
    render(reply(body, "/a"));
    expect(screen.getAllByTestId("path-chip")).toHaveLength(2);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("disambiguates only verified files across streaming blocks and shrinks labels again", async () => {
    check.mockImplementation((paths) => Promise.resolve(paths.filter((p) => !p.includes("missing"))));
    const view = render(reply("web/src/index.ts and missing/index.ts\n\napi/src/index.ts", "/b", true));
    await waitFor(() => { expect(screen.getAllByTestId("path-chip").map((el) => el.textContent)).toEqual(["web/src/index.ts", "api/src/index.ts"]); });
    view.rerender(reply("web/src/index.ts and missing/index.ts", "/b", true));
    await waitFor(() => { expect(screen.getByTestId("path-chip").textContent).toBe("index.ts"); });
  });

  it("drops stale responses after switching checkout and fails closed on errors", async () => {
    const first = deferredPaths();
    check.mockReturnValueOnce(first.promise).mockRejectedValueOnce(new Error("offline"));
    const view = render(reply("notes.md", "/old"));
    await waitFor(() => { expect(check).toHaveBeenCalledTimes(1); });
    view.rerender(reply("notes.md", "/new"));
    await act(async () => { first.resolve(["/old/notes.md"]); await first.promise; });
    expect(check).toHaveBeenLastCalledWith(["/new/notes.md"]);
    expect(screen.queryByTestId("path-chip")).toBeNull();
    expect(view.container.textContent).toBe("notes.md");
  });

  it("caps requests at 64 paths", async () => {
    check.mockImplementation((paths) => Promise.resolve(paths));
    render(reply(Array.from({ length: 65 }, (_, i) => `p${String(i)}.ts`).join(", "), "/many"));
    expect(await screen.findAllByTestId("path-chip")).toHaveLength(65);
    expect(check.mock.calls.map(([paths]) => paths.length)).toEqual([64, 1]);
  });
});
