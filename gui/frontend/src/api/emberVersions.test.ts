// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { expect, it, vi } from "vitest";
import { GetEmberVersionFileResponseSchema, GetEmberVersionResponseSchema, ListEmberVersionsResponseSchema } from "@/gen/codefoundry/v1/ember_pb";
import { getEmberVersion, getEmberVersionFile, listEmberVersions } from "./emberVersions";
import { OutdatedDaemonError } from "./errors";

const client = vi.hoisted(() => ({ listVersions: vi.fn(), getVersion: vi.fn(), getVersionFile: vi.fn() }));
vi.mock("./endpoint", () => ({ daemon: { client: () => Promise.resolve(client) } }));

it("keeps receipt milliseconds, file metadata and complete image bytes, forwarding cancellation", async () => {
  const signal = new AbortController().signal;
  const ref = { taskId: "t-id", version: 3 };
  const row = { ...ref, title: "Notes", outcome: "Ready", warning: "Partial", branch: "feat/notes" };
  const path = "result.png";
  const bytes = Uint8Array.of(0, 1, 255);
  client.listVersions.mockResolvedValueOnce(create(ListEmberVersionsResponseSchema, { versions: [{ ...row, updatedAtMs: 1797031111222n }] }));
  client.getVersion.mockResolvedValueOnce(create(GetEmberVersionResponseSchema, { comparison: { files: [{ path, binary: true }], base: { sha: "abc" } } }));
  client.getVersionFile.mockResolvedValueOnce(create(GetEmberVersionFileResponseSchema, {
    sides: { old: { present: true, binary: true, contents: bytes, truncated: true }, new: { present: true, binary: true, contents: bytes } },
  }));
  expect(await listEmberVersions(ref.taskId, signal)).toEqual([{ ...row, updatedAtMs: 1797031111222 }]);
  expect(await getEmberVersion(ref.taskId, ref.version, signal)).toMatchObject({ base: { sha: "abc" }, files: [{ path, binary: true }] });
  const sides = await getEmberVersionFile(ref.taskId, ref.version, path, signal);
  expect(sides.old.bytes).toBeUndefined();
  expect(sides.new.bytes).toEqual(bytes);
  expect(client.listVersions).toHaveBeenCalledWith({ taskId: ref.taskId }, { signal });
  expect(client.getVersion).toHaveBeenCalledWith(ref, { signal });
  expect(client.getVersionFile).toHaveBeenCalledWith({ ...ref, path }, { signal });
});

it("distinguishes an outdated daemon from an empty history or a missing file", async () => {
  client.listVersions.mockRejectedValueOnce(new ConnectError("unknown", Code.Unimplemented));
  await expect(listEmberVersions("t-id")).rejects.toBeInstanceOf(OutdatedDaemonError);
  client.getVersionFile.mockRejectedValueOnce(new ConnectError("missing", Code.NotFound));
  await expect(getEmberVersionFile("t-id", 1, "x")).rejects.toMatchObject({ code: Code.NotFound });
});
