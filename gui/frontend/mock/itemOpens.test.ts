// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { expect, it } from "vitest";
import { CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { MockFiles } from "./files";
import type { InvokeOut } from "./gitops";
import { World } from "./world";

const WT = "/Users/dev/src/code-foundry";

/** A world whose thread s-1 has a.go changed in its checkout and the fixture files, and the thread's call of a verb. */
function fixture() {
  const world = new World();
  const files = new MockFiles((at) => (at === WT ? { projectId: "repo-cf", baseRef: "origin/main", files: [{ path: "a.go", status: "M", added: 1, deleted: 1 }] } : undefined));
  world.files = files;
  // As server.ts wires it: what a File tab would read.
  world.readFile = (baseDir, path) => files.readFile(baseDir, path, 1n);
  const ctx = create(UiContextSchema, { origin: CallOrigin.CLI, activeThreadId: "s-1" });
  const open = async (name: string, args: Record<string, string>): Promise<unknown> => {
    const res = (await world.invoke(name, ctx, args, false, true)) as InvokeOut;
    return JSON.parse(res.resultJson);
  };
  return { open };
}

// The verbs that open an item's tab answer as the daemon does (internal/command/navigated.go): the
// NavigationResult and nothing more, so that no window test passes on where the tab went, which the
// real reply does not say. The window has that in layoutTab, when the tab took the focus.
it.each<[string, Record<string, string>]>([
  ["file.open", { path: `${WT}/README.md` }],
  ["diff.open", { path: `${WT}/a.go` }],
  ["page.open", { path: `${WT}/docs/hello.html` }],
  ["mcp.open", {}],
])("%s gives the NavigationResult alone", async (name, args) => {
  const { open } = fixture();
  expect(await open(name, { ...args, focus: "true" })).toEqual({ existing: false, focused: true });
  expect(await open(name, { ...args, focus: "false" })).toEqual({ existing: true, focused: false });
});

it("gives it for a page opened in the browser, where no tab opened", async () => {
  const { open } = fixture();
  expect(await open("page.open", { path: `${WT}/docs/hello.html`, browser: "true" })).toEqual({ existing: false, focused: false });
});
