import { create } from "@bufbuild/protobuf";
import { describe, expect, it, vi } from "vitest";
import { PageAccessSchema, PageConsent, PageOwnerSource } from "@/gen/codefoundry/v1/page_pb";
import type { DaemonConnection } from "./endpoint";
import { getArtifactDocument, pageAccessFromJson, toPageAccessView } from "./page";

it("carries a verified artifact ID independently of the legacy bridge and owners", () => {
  const p = create(PageAccessSchema, { path: "/h/a.html", artifactId: "doc", documentId: "d1", artifactSdk: true, consent: PageConsent.NOT_ASKED });
  expect(toPageAccessView(p)).toMatchObject({ artifactId: "doc", documentId: "d1", artifactSdk: true, consent: "not-asked", owners: [] });
  const command = { path: p.path, artifact_id: p.artifactId, document_id: p.documentId, artifact_sdk: true, consent: "allowed" };
  expect(pageAccessFromJson(JSON.stringify(command))).toMatchObject({ artifactId: "doc", documentId: "d1", artifactSdk: true });
  expect(pageAccessFromJson(JSON.stringify({ ...command, document_id: "" }))?.artifactSdk).toBeUndefined();
  expect(toPageAccessView(create(PageAccessSchema, { ...p, artifactId: "" }))?.artifactSdk).toBeUndefined();
  expect(pageAccessFromJson(JSON.stringify({ ...command, artifact_id: "" }))?.documentId).toBeUndefined();
  expect(pageAccessFromJson(JSON.stringify({ ...command, artifact_id: 3 }))?.artifactId).toBeUndefined();
});

it("reads the trust of a page the user, a thread or nobody trusts", () => {
  const trust = (over: object) => {
    const v = toPageAccessView(create(PageAccessSchema, { path: "/h/a.html", consent: PageConsent.NOT_ASKED, trustRevision: "r", ...over }));
    return [v?.trustState, v?.trustRevision, v?.trustHistory];
  };
  expect(trust({ trustState: "manual" })).toEqual(["manual", "r", undefined]);
  expect(trust({ trustState: "sandbox", trustHistory: "restore" })).toEqual(["sandbox", "r", "restore"]);
  // A page a thread created names no state, and the user can still stop trusting it.
  expect(trust({ artifactId: "a" })).toEqual([undefined, "r", undefined]);
});

describe("loading the verified HTML entry", () => {
  const identity = { path: "/h/a.html", artifactId: "a", documentId: "d" };
  const signal = new AbortController().signal;
  function client(response: object) {
    const getPage = vi.fn().mockResolvedValue(response);
    const conn = { client: () => Promise.resolve({ getPage }) } as unknown as DaemonConnection;
    return { getPage, conn };
  }

  it("requests a particular document and accepts even an empty entry", async () => {
    const artifactHtml = new Uint8Array();
    const { getPage, conn } = client({ page: identity, artifactHtml });
    await expect(getArtifactDocument(identity, signal, conn)).resolves.toBe(artifactHtml);
    expect(getPage).toHaveBeenCalledWith({ path: identity.path, documentId: "d" }, { signal });
  });

  it.each([
    ["an older daemon", { page: identity }],
    ["missing metadata", { artifactHtml: Uint8Array.of(1) }],
    ["path", { page: { ...identity, path: "/h/b.html" }, artifactHtml: Uint8Array.of(1) }],
    ["artifact", { page: { ...identity, artifactId: "b" }, artifactHtml: Uint8Array.of(1) }],
    ["document", { page: { ...identity, documentId: "e" }, artifactHtml: Uint8Array.of(1) }],
  ] as const)("rejects a mismatch or omission for %s", async (_why, reply) => {
    await expect(getArtifactDocument(identity, signal, client(reply).conn)).rejects.toThrow(/verify/);
  });

  it("never downgrades a missing document ID to a metadata request", async () => {
    const { getPage, conn } = client({});
    await expect(getArtifactDocument({ ...identity, documentId: "" }, signal, conn)).rejects.toThrow(/identity/);
    expect(getPage).not.toHaveBeenCalled();
  });
});

// A page's owners and where its storage is (docs/notes/page-storage-per-file.md), as the GUI
// reads them from the daemon, and from a daemon that keeps one owner and no storage per file.
describe("toPageAccessView: owners and storage", () => {
  it.each([
    [
      "every owner, the first first, and storage per file",
      { ownerThread: "s-1", ownerSource: PageOwnerSource.PAGES_DIRECTORY, owners: [{ threadId: "s-1", source: PageOwnerSource.PAGES_DIRECTORY }, { threadId: "s-2", source: PageOwnerSource.WRITTEN }], storagePerFile: true },
      { ownerThread: "s-1", owners: [{ thread: "s-1", source: "pages-directory" }, { thread: "s-2", source: "written" }], storagePerFile: true },
    ],
    ["an older daemon: its one owner, the thread's own storage", { ownerThread: "s-1", ownerSource: PageOwnerSource.SHOWN }, { ownerThread: "s-1", owners: [{ thread: "s-1", source: "shown" }], storagePerFile: false }],
    ["no owner", { storagePerFile: true }, { ownerThread: "", owners: [], storagePerFile: true }],
  ])("%s", (_name, over, want) => {
    const p = create(PageAccessSchema, { path: "/h/a.html", consent: "ownerThread" in over ? PageConsent.OWNED : PageConsent.ALLOWED, answer: PageConsent.NOT_ASKED, ...over });
    expect(toPageAccessView(p)).toMatchObject(want);
  });
});

describe("pageAccessFromJson: the page commands' owners", () => {
  it.each([
    ["many owners", { owners: [{ thread: "s-1", source: "written" }, { thread: "s-2", source: "shown" }] }, [{ thread: "s-1", source: "written" }, { thread: "s-2", source: "shown" }]],
    ["an older daemon's JSON: the owner alone", {}, [{ thread: "s-1", source: "written" }]],
    ["junk owners are left out", { owners: [{ thread: "", source: "shown" }, { thread: "s-3", source: "nope" }, "x"] }, [{ thread: "s-1", source: "written" }]],
  ])("%s", (_name, over, owners) => {
    const v = pageAccessFromJson(JSON.stringify({ path: "/h/a.html", owner_thread: "s-1", owner_source: "written", consent: "owned", answer: "not-asked", ...over }));
    expect(v?.owners).toEqual(owners);
  });
});
