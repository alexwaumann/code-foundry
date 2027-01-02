import { Code, ConnectError } from "@connectrpc/connect";
import { describe, expect, it, vi } from "vitest";
import { listingMessage } from "@/components/palette/usePathListing";
import { listDirectories, listSkills, PathRejectedError, searchFiles, SKILL_CHECKOUTS, toSkillView } from "./filesystem";
import { read } from "./reads";

vi.mock("./reads", () => ({ read: vi.fn() }));

describe("toSkillView", () => {
  it.each([
    [
      "project scope",
      { name: "review", description: "Review it.", projectId: "r-1", checkout: "/w", path: "/w/.claude/skills/review/SKILL.md" },
      { name: "review", description: "Review it.", scope: "project", projectId: "r-1", path: "/w/.claude/skills/review/SKILL.md" },
    ],
    [
      "from the app or a plugin",
      { name: "hello", description: "Say hello.", app: true },
      { name: "hello", description: "Say hello.", scope: "app", projectId: "", path: "" },
    ],
    [
      "user scope, no description",
      { name: "commit", path: "/h/.claude/commands/commit.md" },
      { name: "commit", description: "", scope: "user", projectId: "", path: "/h/.claude/commands/commit.md" },
    ],
  ] as const)("%s", (_name, init, want) => {
    expect(toSkillView(init)).toEqual(want);
  });
});

describe("listingMessage", () => {
  it.each([
    ["a refused prefix says why", new PathRejectedError("/etc/ is outside your home directory"), "/etc/ is outside your home directory"],
    ["anything else stays quiet", new ConnectError("down", Code.Unavailable), null],
  ])("%s", (_name, err, want) => {
    expect(listingMessage(err)).toBe(want);
  });
});

// The palette's path prompt asks before anything is typed: the home folder, not a refusal.
it("lists the home folder for an empty input", async () => {
  vi.mocked(read).mockResolvedValueOnce({ items: [], completion: "~/", more: false });
  await listDirectories("");
  expect(vi.mocked(read).mock.lastCall?.slice(0, 2)).toEqual(["file.directories", { prefix: "~" }]);
});

describe("searchFiles", () => {
  it("reads file.match of the checkout, with the limit asked for", async () => {
    vi.mocked(read).mockResolvedValueOnce({ items: [{ projectId: "p", checkout: "/w", path: "src", dir: true, ignored: false, pathPositions: [], projectPositions: [] }], more: true, includedCapped: false });
    await expect(searchFiles({ projectId: "p", path: "/w", query: "s", limit: 20 })).resolves.toEqual({ matches: [{ path: "src", isDir: true, ignored: false }], truncated: true });
    expect(read).toHaveBeenCalledWith("file.match", { checkouts: ["/w"], query: "s", limit: 20 }, expect.objectContaining({ signal: undefined }));
  });

  it("errors pass through", async () => {
    const err = new ConnectError("no project has a checkout at /zz", Code.NotFound);
    vi.mocked(read).mockRejectedValueOnce(err);
    await expect(searchFiles({ projectId: "zz", path: "/zz", query: "" })).rejects.toBe(err);
  });
});

describe("listSkills", () => {
  it("asks for more checkouts than one call takes in batches, with the user's and the app's in the last", async () => {
    const checkouts = Array.from({ length: SKILL_CHECKOUTS + 1 }, (_, i) => `/w/${String(i)}`);
    vi.mocked(read).mockReset();
    vi.mocked(read).mockImplementation((_name, args) => {
      const { worktree = [], app } = args as { worktree?: string[]; app?: string };
      const own = worktree.map((c) => ({ name: c === "/w/0" ? "help" : `s${c.slice(3)}`, checkout: c, path: `${c}/.claude/skills/x/SKILL.md`, projectId: "p" }));
      // The app's help, which an earlier batch has by name.
      return Promise.resolve({ items: [], folders: app ? [...own, { name: "help", app: true }, { name: "pages", app: true }] : own });
    });
    const got = await listSkills(checkouts, true);
    expect(vi.mocked(read).mock.calls.map(([, a]) => a)).toEqual([
      { worktree: ["/w/16"], user: true, app: "include" },
      { worktree: checkouts.slice(0, SKILL_CHECKOUTS) },
    ]);
    expect(got.map((s) => s.name)).toEqual(["help", ...checkouts.slice(1).map((c) => `s${c.slice(3)}`), "pages"]);
  });
});
