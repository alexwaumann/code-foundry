import { create } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { describe, expect, it } from "vitest";
import { PreviewFileResponseSchema, ReadFileResponseSchema, StreamFileResponseSchema } from "@/gen/codefoundry/v1/filesystem_pb";
import type { DaemonConnection } from "./endpoint";
import { blankFile, canEdit, mediaKind, previewFile, streamFile, toFileReadView } from "./files";

/** A connection whose FilesystemService answers `methods`, recording what each was asked. */
function connected(methods: Record<string, () => Promise<unknown>>) {
  const asked: [string, unknown][] = [];
  const client = Object.fromEntries(
    Object.entries(methods).map(([name, answer]) => [
      name,
      (req: unknown) => {
        asked.push([name, req]);
        return answer();
      },
    ]),
  );
  const conn = { client: () => Promise.resolve(client), resolveEndpoint: () => Promise.resolve({ baseUrl: "http://127.0.0.1:7777", token: "t" }) } as unknown as DaemonConnection;
  return { asked, conn };
}

describe("media reads", () => {
  it("a video read has no bytes, no text, and is not editable", () => {
    const v = toFileReadView(create(ReadFileResponseSchema, { size: 3_100_000n, binary: true, media: true, mimeType: "video/webm", resolvedPath: "/x/demo.webm" }));
    expect([v.media, v.binary, v.text, v.image, v.pdf, v.size, v.mime]).toEqual([true, true, null, null, null, 3_100_000, "video/webm"]);
    expect(canEdit(v)).toBe(false);
  });

  it("a view made by hand without the new fields edits as before", () => {
    const { media: _m, ...old } = blankFile("/x/a.txt");
    expect(canEdit(old)).toBe(true);
    expect(canEdit({ ...old, media: true })).toBe(false);
  });

  it.each([
    ["video/mp4", "video"],
    ["video/quicktime", "video"],
    ["audio/mpeg", "audio"],
    ["audio/mp4", "audio"],
    ["image/png", null],
    ["text/plain", null],
    ["", null],
  ])("mediaKind(%s) is %s", (mime, kind) => {
    expect(mediaKind(mime)).toBe(kind);
  });
});

describe("streamFile", () => {
  it("joins the grant's URL to the daemon's base URL", async () => {
    const { asked, conn } = connected({
      streamFile: () => Promise.resolve(create(StreamFileResponseSchema, { url: "/media/abc/a%20b.mp4", mimeType: "video/mp4", size: 2700n, modifiedAt: 1_700_000_000_000n })),
    });
    const s = await streamFile("/x", "a b.mp4", conn);
    expect(asked).toEqual([["streamFile", { baseDir: "/x", path: "a b.mp4" }]]);
    expect(s).toEqual({ url: "http://127.0.0.1:7777/media/abc/a%20b.mp4", mime: "video/mp4", size: 2700, modifiedAtMs: 1_700_000_000_000 });
  });

  it("a refusal stays an error with its message", async () => {
    const refused = connected({ streamFile: () => Promise.reject(new ConnectError("/x/a.txt is not a video or audio file", Code.InvalidArgument)) });
    await expect(streamFile("/x", "a.txt", refused.conn)).rejects.toThrow("is not a video or audio file");
  });
});

describe("previewFile", () => {
  it.each([
    ["a daemon with grant hosts", "http://0123456789abcdef0123456789abcdef.localhost:4242/a%20b.html"],
    ["a daemon with no pages listener", "/preview/g/a%20b.html", "http://127.0.0.1:7777/preview/g/a%20b.html"],
  ])("asks for the grant's own origin and loads what %s answers", async (_name, url, want = url) => {
    const { asked, conn } = connected({ previewFile: () => Promise.resolve(create(PreviewFileResponseSchema, { url, scope: "/x" })) });
    const p = await previewFile("/x", "a b.html", conn);
    expect(asked).toEqual([["previewFile", { baseDir: "/x", path: "a b.html", grantHost: true }]]);
    expect(p.url).toBe(want);
  });
});
