// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { expect, it } from "vitest";
import { CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { MockFiles } from "./files";
import { panes } from "./layout";
import { World } from "./world";

const WT = "/Users/dev/src/code-foundry";

/** A world whose thread s-1 has a.go and b.go changed in its checkout, and the diff tabs opened in it. */
function fixture() {
  const world = new World();
  world.files = new MockFiles((at) => (at === WT ? { projectId: "repo-cf", baseRef: "origin/main", files: [{ path: "a.go", status: "M", added: 1, deleted: 1 }, { path: "b.go", status: "M", added: 1, deleted: 0 }] } : undefined));
  const inThread = create(UiContextSchema, { origin: CallOrigin.CLI, activeThreadId: "s-1" });
  const diffs = (kind = "diff") => {
    // With no window the thread's tabs wait for it, remembered; a tab of no thread is in a pane.
    const st = world.layout.state();
    const remembered = Object.values(st.threads ?? {}).flatMap((t) => t.remembered?.tabs.map((r) => r.tab) ?? []);
    const shown = st.spaces.flatMap((sp) => panes(sp.root).flatMap((p) => p.tabs ?? []));
    return [...remembered, ...shown].filter((t) => t.kind === kind).map((t) => t.params ?? {});
  };
  // A refusal is thrown as the call is made: as a rejection, for expect.
  const open = (ctx: typeof inThread, args: Record<string, string>) => Promise.resolve().then(async () => world.invoke("diff.open", ctx, args, false, true));
  return { world, inThread, diffs, open };
}

// diff.open --commit and --line (commands_view_diff.go): a commit against its parent, and a line of one file marked.
it("opens a commit and a line of a file", async () => {
  const { inThread, diffs, open } = fixture();
  await open(inThread, { path: `${WT}/a.go`, line: "3", "end-line": "5", side: "base" });
  expect(diffs()).toEqual([expect.objectContaining({ path: "a.go", line: "3", endLine: "5", side: "base" })]);
  await open(inThread, { commit: "HEAD~1", path: `${WT}/b.go`, line: "2" });
  expect(diffs()[1]).toMatchObject({ commit: expect.any(String) as string, base: expect.stringMatching(/^ref:/) as string, head: expect.stringMatching(/^ref:/) as string, path: "b.go", line: "2", thread: "s-1" });
  for (const [args, arg] of [
    [{ line: "3" }, "line"],
    [{ path: `${WT}/a.go\n${WT}/b.go`, line: "3" }, "line"],
    [{ path: `${WT}/a.go`, side: "base" }, "side"],
    [{ path: `${WT}/a.go`, line: "5", "end-line": "4" }, "end-line"],
    [{ commit: "HEAD", base: "main" }, "commit"],
  ] as const) await expect(open(inThread, args), arg).rejects.toMatchObject({ kind: "invalid" });
});

// diff.open --repo with --path: the file relative to the checkout that holds it, at a line of either side; no thread needed.
it("opens a pull request's diff at a file of a checkout, with or without a thread", async () => {
  const { inThread, diffs, open } = fixture();
  await open(inThread, { repo: "o/r", number: "3", path: `${WT}/src/a.go`, line: "4", side: "base" });
  expect(diffs("prdiff")).toEqual([expect.objectContaining({ path: "src/a.go", line: "4", side: "base" })]);
  const outside = create(UiContextSchema, { origin: CallOrigin.CLI, activeWorktreePath: WT });
  await open(outside, { repo: "o/r", number: "3", path: `${WT}/b.go` });
  await expect(open(outside, { repo: "o/r", number: "3", path: "/elsewhere/b.go" })).rejects.toMatchObject({ kind: "invalid" });
  await expect(open(outside, { repo: "o/r", number: "3", commit: "HEAD" })).rejects.toMatchObject({ kind: "invalid" });
});

it("finds a pull request's file in a checkout of its repository, with no context", async () => {
  const { world, diffs, open } = fixture();
  const slug = world.projects.get("repo-cf")?.githubSlug ?? "";
  expect(slug).not.toBe("");
  await open(create(UiContextSchema, { origin: CallOrigin.CLI }), { repo: slug, number: "3", path: `${WT}/docs/a.md`, line: "2" });
  expect(diffs("prdiff")).toEqual([expect.objectContaining({ path: "docs/a.md", line: "2" })]);
  await expect(open(create(UiContextSchema, { origin: CallOrigin.CLI }), { repo: "o/r", number: "3", path: `${WT}/docs/a.md` })).rejects.toMatchObject({ kind: "invalid" });
});
