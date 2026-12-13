import { describe, expect, it } from "vitest";
import { readArtifactReview, validPermissionRequest } from "./artifactPermissions";

const identity = { path: "/Users/me/dashboard.html", artifactId: "a1" };
const group = { name: "pr.read", decision: "allow", description: "read pull requests" };
const valid = { path: identity.path, artifact_id: "a1", revision: "r1", groups: [group] };

describe("artifact permission requests", () => {
  const doc = { ...identity, documentId: "d1" };
  const ask = { name: "projects.read", decision: "ask", description: "read projects" };
  const json = JSON.stringify({ ...valid, document_id: "d1", groups: [group, ask] });
  it("returns only the requested groups with host descriptions", () => {
    expect(readArtifactReview(json, doc, ["projects.read"])).toEqual({ revision: "r1", groups: [ask] });
    expect(() => readArtifactReview(json, doc, ["projects.read", "pr.manage"])).toThrow(/verify/);
    expect(() => readArtifactReview(json, doc, ["pr.read"])).toThrow(/verify/);
    expect(() => readArtifactReview(json, { ...doc, documentId: "d2" }, ["projects.read"])).toThrow(/verify/);
  });

  it("shows key names only in the host review and refuses malformed lists", () => {
    const input = (keys: unknown) => JSON.stringify({ ...valid, document_id: "d1", credential_keys: keys });
    expect(readArtifactReview(input(["token"]), doc).credentialKeys).toEqual(["token"]);
    expect(readArtifactReview(input(["token"]), doc, ["pr.read"])).toEqual({ revision: "r1", groups: [group] });
    for (const bad of [null, "token", [5], ["a", "a"], ["a/b"], [""]]) {
      expect(() => readArtifactReview(input(bad), doc)).toThrow(/verify/);
    }
  });

  it("rejects malformed or duplicate names before command serialization", () => {
    expect(validPermissionRequest(["projects.read", "pr.read"])).toBe(true);
    for (const bad of [null, "pr.read", [], [null], ["pr.read\npr.manage"], ["a".repeat(65)], ["pr.read","pr.read"], Array.from({ length: 33 }, (_,i) => "a" + String(i))]) {
      expect(validPermissionRequest(bad)).toBe(false);
    }
  });
});

describe("saved artifact decisions", () => {
  it("binds the response to the displayed file and artifact", () => {
    expect(readArtifactReview(JSON.stringify(valid), identity)).toEqual({ ...identity, revision: "r1", groups: [group] });
  });

  it("requires the current edition when the daemon advertises one", () => {
    const current = { ...identity, documentId: "d1" };
    const saved = JSON.stringify({ ...valid, document_id: "d1" });
    expect(readArtifactReview(saved, current)).toMatchObject(current);
    expect(() => readArtifactReview(JSON.stringify(valid), current)).toThrow(/verify/);
    expect(() => readArtifactReview(saved, { ...current, documentId: "d2" })).toThrow(/verify/);
  });

  it.each([
    ["invalid JSON", "{"],
    ["no response", "null"],
    ["wrong path", JSON.stringify({ ...valid, path: "/another.html" })],
    ["replaced", JSON.stringify({ ...valid, artifact_id: "a2" })],
    ["no revision", JSON.stringify({ ...valid, revision: "" })],
    ["no decisions", JSON.stringify({ ...valid, groups: undefined })],
    ["duplicate", JSON.stringify({ ...valid, groups: [group, group] })],
    ["unanswered", JSON.stringify({ ...valid, groups: [{ ...group, decision: "ask" }] })],
    ["extra command flag", JSON.stringify({ ...valid, groups: [{ ...group, name: "pr.read\nthreads.read" }] })],
    ["partial result", JSON.stringify({ ...valid, groups: [group, null] })],
  ])("rejects %s", (_why, json) => {
    expect(() => readArtifactReview(json, identity)).toThrow(/verify/);
  });
});
