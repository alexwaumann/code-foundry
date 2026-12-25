import { beforeEach, expect, it, vi } from "vitest";
import { getRepoActivity } from "./gh";
import { read } from "./reads";

vi.mock("./reads", () => ({ read: vi.fn(), WINDOW: {} }));

const readMock = vi.mocked(read);

beforeEach(() => readMock.mockReset());

it("reads a project's default branch from project.list, with GitHub's conclusions in the window's words", async () => {
  readMock.mockResolvedValueOnce({
    items: [
      {
        activity: {
          repo: "o/r",
          defaultBranch: {
            branch: "main",
            checks: { state: "failure", total: 3, passed: 1, failed: 2, pending: 0, skipped: 0 },
            failing: [{ name: "build", workflow: "CI", url: "https://ci/1", conclusion: "timed-out" }, { name: "lint", conclusion: "failure" }],
            fetchedAt: "2026-12-25T10:00:00Z",
          },
        },
      },
    ],
  } as never);
  const a = await getRepoActivity("p1");
  expect(readMock).toHaveBeenCalledWith("project.list", { project: "p1" }, expect.objectContaining({ select: ["items.activity.repo", "items.activity.defaultBranch"] }));
  expect(a).toEqual({
    repoSlug: "o/r",
    defaultBranch: {
      branch: "main",
      rollup: { state: "failure", total: 3, passed: 1, failed: 2, pending: 0, skipped: 0 },
      failing: [
        { name: "build", workflow: "CI", url: "https://ci/1", conclusion: "timed_out" },
        { name: "lint", workflow: "", url: "", conclusion: "failure" },
      ],
      fetchedAtMs: Date.parse("2026-12-25T10:00:00Z"),
      lastError: "",
    },
  });
});

it.each([
  ["a project off GitHub (no activity)", { items: [{}] }],
  ["a repository no poll has read (no default branch)", { items: [{ activity: { repo: "o/r" } }] }],
])("%s has no default branch", async (_name, answer) => {
  readMock.mockResolvedValueOnce(answer as never);
  expect((await getRepoActivity("p1")).defaultBranch).toBeNull();
});

it("a branch without checks is none, and a poll's error is kept", async () => {
  readMock.mockResolvedValueOnce({ items: [{ activity: { repo: "o/r", defaultBranch: { branch: "main", failing: [], error: "not found" } } }] } as never);
  const d = (await getRepoActivity("p1")).defaultBranch;
  expect(d?.rollup.state).toBe("none");
  expect(d?.fetchedAtMs).toBeNull();
  expect(d?.lastError).toBe("not found");
});
