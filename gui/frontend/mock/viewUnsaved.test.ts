// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { expect, it } from "vitest";
import { CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { PageCallFailureSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import { pluginPageActions } from "./artifactActions";
import { MockFiles } from "./files";
import { HOME } from "./filesystem";
import { pageResource, type PageCaller } from "./pageResources";
import { operationsOf } from "./pluginPages";
import { World } from "./world";

/**
 * A plugin's view of a File tab is the editor of its tab's file (internal/store/plugin
 * own_file_test.go): it hands in, reads back, saves and drops the user's unsaved text of that file,
 * and of no other. The file is the tab's, which the plugin store says (PageCaller.file).
 */
const own = `${HOME}/notes/a.env`, other = `${HOME}/notes/b.env`;

function fixture() {
  const world = new World();
  const files = world.files = new MockFiles(() => undefined);
  for (const path of [own, other]) files.writeFile({ path, baseDir: "", contents: new TextEncoder().encode("A=1\n"), modifiedAt: 0n, size: 0n, force: true, create: false });
  const signal = new AbortController().signal;
  const caller = (file: string): PageCaller => ({ path: "", view: "viewer/file/x", check: () => undefined, ...(file && { file }) });
  const act = pluginPageActions(world);
  const invoke = (command: string, args: object, file = own) => act(caller(file), { command, argsJson: JSON.stringify(args), yes: false, confirmationId: "", approved: false }, signal);
  const read = (args: object, file = own) => pageResource(world, caller(file), { resource: "file.unsaved", argsJson: JSON.stringify(args) }, signal);
  return { files, world, invoke, read };
}

const failure = async (p: Promise<unknown>) => {
  const err = ConnectError.from(await p.then(() => null, (e: unknown) => e));
  return { code: err.code, page: err.findDetails(PageCallFailureSchema)[0]?.code, message: err.rawMessage };
};

it("offers what is about a File tab's file only to a page in one", () => {
  expect(operationsOf(undefined, own).commands).toEqual(expect.arrayContaining(["file.edit", "file.discard"]));
  expect(operationsOf(undefined, own).reads).toContain("file.unsaved");
  expect(operationsOf("s-1").commands).not.toContain("file.edit");
  expect(operationsOf("s-1").reads).not.toContain("file.unsaved");
});

it("hands in, reads back, saves and drops the text of its own file", async () => {
  const { files, invoke, read } = fixture();
  // Typed over the version the view read.
  const base = files.readFile("", own, 0n).etag ?? "";
  const { dataJson = "" } = await invoke("file.edit", { path: own, text: "A=2\n", etag: base });
  const { etag } = JSON.parse(dataJson) as { etag: string };
  expect(JSON.parse(await read({ path: own }))).toEqual({ path: own, text: "A=2\n", etag, base });
  // Two tabs on one file: a hand-in over an older text is refused.
  await invoke("file.edit", { path: own, text: "A=3\n", etag });
  expect(await failure(invoke("file.edit", { path: own, text: "A=4\n", etag }))).toMatchObject({ page: "changed" });
  await invoke("file.write", { path: own });
  expect(files.textOf(own)).toBe("A=3\n");
  expect(await failure(read({ path: own }))).toMatchObject({ page: "not-found" });
  await invoke("file.edit", { path: own, text: "A=5\n" });
  expect(JSON.parse((await invoke("file.discard", { path: own })).dataJson ?? "")).toEqual({ path: own, discarded: true });
  expect(files.unsaved.has(own)).toBe(false);
});

it("refuses another file, and a page with no File tab, and says nothing of the text", async () => {
  const { files, world, invoke, read } = fixture();
  files.unsaved.edit(other, other, "SECRET=1\n", "");
  for (const call of [invoke("file.edit", { path: other, text: "x" }), invoke("file.discard", { path: other }), invoke("file.write", { path: other }), read({ path: other })]) {
    const why = await failure(call);
    expect(why).toMatchObject({ code: Code.InvalidArgument, page: "invalid", message: expect.stringContaining("own File tab") as string });
    expect(why.message).not.toContain("SECRET");
  }
  expect(await failure(read({ path: own }, ""))).toMatchObject({ page: "failed", message: expect.stringContaining("only for a plugin's view of a File tab") as string });
  // A page that says it is a view, or the CLI: the window's and the view's alone.
  for (const origin of [CallOrigin.PAGE, CallOrigin.CLI]) {
    const ctx = Object.assign(create(UiContextSchema, { origin, pagePath: `${HOME}/notes/x.html` }), { viewFile: other });
    const err = ConnectError.from(await (async () => world.invoke("file.discard", ctx, { path: other }, false, true))().catch((e: unknown) => e));
    expect(err.code).toBe(Code.PermissionDenied);
  }
  expect(files.unsaved.get(other)?.text).toBe("SECRET=1\n");
});
