// @vitest-environment node
import { Code } from "@connectrpc/connect";
import { expect, it } from "vitest";
import { HOME } from "./filesystem";
import { MockPages } from "./pages";

it("lets a trusted self-contained page fetch as the document it was served", () => {
  const pages = new MockPages();
  let bytes = new TextEncoder().encode("<!-- cf:artifact v1 -->");
  pages.world = { bytesAt: () => bytes, resolve: path => path, kindAt: () => "file", threadExists: () => false, shownBy: () => [] };
  const path = HOME + "/dashboard.html";
  const { documentId = "" } = pages.script(path, { artifact: "a" });
  const code = (change: object) => {
    try {
      pages.checkFetch({ path, artifactId: "a", documentId, ...change });
    } catch (err) {
      return (err as { code: Code }).code;
    }
    return undefined;
  };
  expect(code({})).toBeUndefined();
  expect(code({ artifactId: "b" })).toBe(Code.PermissionDenied);
  expect(code({ documentId: "old" })).toBe(Code.FailedPrecondition);
  expect(code({ path: HOME + "/other.html" })).toBe(Code.FailedPrecondition);
  bytes = new TextEncoder().encode("<!-- cf:artifact v1 -->edited");
  expect(code({})).toBe(Code.FailedPrecondition);
  const edited = pages.getPage(path).page;
  expect(code({ documentId: edited.documentId })).toBeUndefined();
  pages.setTrust({ path, revision: edited.trustRevision ?? "", action: "untrust" });
  expect(code({ documentId: edited.documentId })).toBe(Code.FailedPrecondition);
});
