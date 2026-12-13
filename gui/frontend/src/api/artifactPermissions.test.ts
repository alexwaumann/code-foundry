import { describe, expect, it } from "vitest";
import { readArtifactReview } from "./artifactPermissions";

const identity = { path: "/Users/me/dashboard.html", artifactId: "a1" };
const group = { name: "pr.read", decision: "allow", description: "read pull requests" };
const valid = { path: identity.path, artifact_id: "a1", revision: "r1", groups: [group] };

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
