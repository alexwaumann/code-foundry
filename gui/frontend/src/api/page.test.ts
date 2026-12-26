import { create } from "@bufbuild/protobuf";
import { describe, expect, it, vi } from "vitest";
import { PageAccessSchema, PageOwnerSource } from "@/gen/codefoundry/v1/page_pb";
import type { DaemonConnection } from "./endpoint";
import { getArtifactDocument, getPageKeys, toPageAccessView } from "./page";

const invokeCommand = vi.hoisted(() => vi.fn());
vi.mock("./command", () => ({ invokeCommand }));

it("carries a trusted page's identity, and a document only with it", () => {
  const p = create(PageAccessSchema, { path: "/h/a.html", trusted: true, artifactId: "doc", documentId: "d1", artifactSdk: true });
  expect(toPageAccessView(p)).toMatchObject({ trusted: true, artifactId: "doc", documentId: "d1", artifactSdk: true, owners: [] });
  expect(toPageAccessView(create(PageAccessSchema, { ...p, artifactId: "" }))).not.toHaveProperty("artifactSdk");
  expect(toPageAccessView(undefined)).toBeNull();
});

it("reads the trust of a page the user, a thread or nobody trusts", () => {
  const trust = (over: object) => {
    const v = toPageAccessView(create(PageAccessSchema, { path: "/h/a.html", trustRevision: "r", ...over }));
    return [v?.trusted, v?.trustedByUser, v?.trustRevision, v?.trustHistory];
  };
  expect(trust({ trusted: true, trustedByUser: true })).toEqual([true, true, "r", undefined]);
  expect(trust({ trusted: true })).toEqual([true, undefined, "r", undefined]);
  expect(trust({ trustHistory: "restore" })).toEqual([false, undefined, "r", "restore"]);
});

it("reads a page's saved keys only for the page asked about", async () => {
  const identity = { path: "/h/a.html", artifactId: "a" };
  const read = (over: object) => {
    invokeCommand.mockResolvedValue({ resultJson: JSON.stringify({ path: identity.path, artifactId: "a", trusted: true, etag: "r", credentials: [], ...over }) });
    return getPageKeys(identity, {} as Parameters<typeof getPageKeys>[1], new AbortController().signal);
  };
  const credentials = [{ key: "tracker", service: "https://api.test" }];
  await expect(read({ credentials })).resolves.toEqual({ revision: "r", keys: credentials });
  await expect(read({})).resolves.toEqual({ revision: "r", keys: [] });
  await expect(read({ credentials: [{ key: "any" }] })).resolves.toEqual({ revision: "r", keys: [{ key: "any", service: "" }] });
  await expect(read({ artifactId: "b" })).rejects.toThrow(/changed/);
  await expect(read({ path: "/h/b.html" })).rejects.toThrow(/changed/);
});

describe("loading the verified HTML entry", () => {
  const identity = { path: "/h/a.html", artifactId: "a", documentId: "d" };
  const signal = new AbortController().signal;
  // PageService.Open, whose one message is `opened`.
  function client(opened: object) {
    const open = vi.fn(async function* () { yield await Promise.resolve({ update: { case: "html", value: opened } }); });
    const conn = { client: () => Promise.resolve({ open }) } as unknown as DaemonConnection;
    return { open, conn };
  }

  it("requests a particular document and accepts even an empty entry", async () => {
    const artifactHtml = new Uint8Array();
    const { open, conn } = client({ page: identity, artifactHtml });
    await expect(getArtifactDocument(identity, signal, conn)).resolves.toBe(artifactHtml);
    expect(open).toHaveBeenCalledWith({ page: { case: "html", value: identity } }, { signal });
  });

  it.each([
    ["a reply with no document", { page: identity }],
    ["missing metadata", { artifactHtml: Uint8Array.of(1) }],
    ["path", { page: { ...identity, path: "/h/b.html" }, artifactHtml: Uint8Array.of(1) }],
    ["artifact", { page: { ...identity, artifactId: "b" }, artifactHtml: Uint8Array.of(1) }],
    ["document", { page: { ...identity, documentId: "e" }, artifactHtml: Uint8Array.of(1) }],
  ] as const)("rejects a mismatch or omission for %s", async (_why, reply) => {
    await expect(getArtifactDocument(identity, signal, client(reply).conn)).rejects.toThrow(/verify/);
  });

  it("never downgrades a missing document ID to a metadata request", async () => {
    const { open, conn } = client({});
    await expect(getArtifactDocument({ ...identity, documentId: "" }, signal, conn)).rejects.toThrow(/identity/);
    expect(open).not.toHaveBeenCalled();
  });
});

describe("toPageAccessView: owners", () => {
  it.each([
    [
      "every owner, the first first",
      { ownerThread: "s-1", ownerSource: PageOwnerSource.PAGES_DIRECTORY, owners: [{ threadId: "s-1", source: PageOwnerSource.PAGES_DIRECTORY }, { threadId: "s-2", source: PageOwnerSource.WRITTEN }] },
      { ownerThread: "s-1", ownerSource: "pages-directory", owners: [{ thread: "s-1", source: "pages-directory" }, { thread: "s-2", source: "written" }] },
    ],
    ["no owner", {}, { ownerThread: "", ownerSource: "", owners: [] }],
  ])("%s", (_name, over, want) => {
    expect(toPageAccessView(create(PageAccessSchema, { path: "/h/a.html", ...over }))).toMatchObject(want);
  });
});
