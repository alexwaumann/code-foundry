// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { expect, it, vi } from "vitest";
import { GetEmberVersionFileResponseSchema } from "@/gen/codefoundry/v1/ember_pb";
import { getEmberVersion, getEmberVersionFile, listEmberVersions } from "./emberVersions";

const client = vi.hoisted(() => ({ getVersionFile: vi.fn() }));
vi.mock("@/api/endpoint", () => ({ daemon: { client: () => Promise.resolve(client) } }));
const read = vi.hoisted(() => vi.fn());
vi.mock("@/api/reads", () => ({ read }));

it("reads the versions and their files by name, with milliseconds, letters and the sides' labels", async () => {
  const signal = new AbortController().signal;
  read.mockResolvedValueOnce({ items: [{ taskId: "t-id", version: 3, updatedAt: "2026-12-12T10:38:31.222Z", title: "Notes", outcome: "Ready", branch: "feat/notes" }] });
  expect(await listEmberVersions("t-id", signal)).toEqual([
    { taskId: "t-id", version: 3, updatedAtMs: Date.parse("2026-12-12T10:38:31.222Z"), title: "Notes", outcome: "Ready", branch: "feat/notes", warning: "" },
  ]);
  expect(read).toHaveBeenLastCalledWith("ember.task.versions", { id: "t-id" }, { signal });

  read.mockResolvedValueOnce({
    base: { kind: "merge-base", ref: "origin/main", commit: "abc" }, head: { kind: "working-tree" },
    items: [
      { path: "result.png", status: "added", added: 0, deleted: 0, binary: true, submodule: false, headEtag: "" },
      { path: "run.sh", oldPath: "go.sh", status: "renamed", added: 1, deleted: 1, binary: false, submodule: false, baseMode: "100644", headMode: "100755", headEtag: "" },
    ],
    more: false, totals: { files: 2, added: 1, deleted: 1 }, skippedNames: 0, refusedFiles: 1,
  });
  expect(await getEmberVersion("t-id", 3, signal)).toEqual({
    files: [
      { path: "result.png", oldPath: "", status: "A", added: 0, deleted: 0, binary: true, submodule: false },
      { path: "run.sh", oldPath: "go.sh", status: "R", added: 1, deleted: 1, binary: false, submodule: false, mode: { from: "100644", to: "100755" } },
    ],
    truncated: false, totalFiles: 2, totalAdded: 1, totalDeleted: 1,
    base: { source: { kind: "merge-base" }, label: "origin/main", sha: "abc" },
    head: { source: { kind: "working" }, label: "Working tree", sha: "" },
    baseRef: "origin/main", error: "", skippedNames: 0, refusedFiles: 1,
  });
  expect(read).toHaveBeenLastCalledWith("ember.task.version", { id: "t-id", version: 3 }, { signal });
});

it("reads a saved file's sides over its RPC, an image's bytes whole", async () => {
  const signal = new AbortController().signal;
  const bytes = Uint8Array.of(0, 1, 255);
  client.getVersionFile.mockResolvedValueOnce(create(GetEmberVersionFileResponseSchema, {
    sides: { old: { present: true, binary: true, contents: bytes, truncated: true }, new: { present: true, binary: true, contents: bytes } },
  }));
  const sides = await getEmberVersionFile("t-id", 3, "result.png", signal);
  expect(sides.old.bytes).toBeUndefined();
  expect(sides.new.bytes).toEqual(bytes);
  expect(client.getVersionFile).toHaveBeenCalledWith({ taskId: "t-id", version: 3, path: "result.png" }, { signal });
  client.getVersionFile.mockRejectedValueOnce(new ConnectError("missing", Code.NotFound));
  await expect(getEmberVersionFile("t-id", 1, "x")).rejects.toMatchObject({ code: Code.NotFound });
});
