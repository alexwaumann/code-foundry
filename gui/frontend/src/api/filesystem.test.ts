import { create } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { describe, expect, it } from "vitest";
import { SkillSchema, SkillScope } from "@/gen/codefoundry/v1/filesystem_pb";
import { listingMessage } from "@/components/palette/usePathListing";
import type { DaemonConnection } from "./endpoint";
import { PathRejectedError, searchFiles, toSkillView } from "./filesystem";

describe("toSkillView", () => {
  it.each([
    [
      "project scope",
      { name: "review", description: "Review it.", scope: SkillScope.PROJECT, projectId: "r-1", path: "/w/.claude/skills/review/SKILL.md" },
      { name: "review", description: "Review it.", scope: "project", projectId: "r-1", path: "/w/.claude/skills/review/SKILL.md" },
    ],
    [
      "from the app or a plugin",
      { name: "hello", description: "Say hello.", scope: SkillScope.APP, path: "/h/.code-foundry/claude/.claude/skills/hello/SKILL.md" },
      { name: "hello", description: "Say hello.", scope: "app", projectId: "", path: "/h/.code-foundry/claude/.claude/skills/hello/SKILL.md" },
    ],
    [
      "user scope, no description",
      { name: "commit", scope: SkillScope.USER, path: "/h/.claude/commands/commit.md" },
      { name: "commit", description: "", scope: "user", projectId: "", path: "/h/.claude/commands/commit.md" },
    ],
  ] as const)("%s", (_name, init, want) => {
    expect(toSkillView(create(SkillSchema, init))).toEqual(want);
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

describe("searchFiles requests", () => {
  /** A connection whose FilesystemService client answers with res (or fails with err). */
  function fakeConn(res: unknown, err?: Error) {
    const handler = () => () => (err === undefined ? Promise.resolve(res) : Promise.reject(err));
    const client = { searchFiles: handler() };
    const conn = { client: () => Promise.resolve(client) } as unknown as DaemonConnection;
    return { conn };
  }

  it("errors pass through", async () => {
    const err = new ConnectError("project zz not found", Code.NotFound);
    const { conn } = fakeConn(undefined, err);
    await expect(searchFiles({ projectId: "zz", query: "" }, conn)).rejects.toBe(err);
  });
});
