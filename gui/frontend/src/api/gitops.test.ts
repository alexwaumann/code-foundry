import { create, toJsonString } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { describe, expect, it } from "vitest";
import { ThreadSchema } from "@/gen/codefoundry/v1/thread_lifecycle_pb";
import { GitOpKind, GitOpSchema, GitOpState } from "@/gen/codefoundry/v1/gitops_pb";
import { isGitOpFailure, isGitOpResult } from "./gitops";

const op = create(GitOpSchema, {
  id: "op-3",
  kind: GitOpKind.PR_CREATE,
  state: GitOpState.SUCCEEDED,
  title: "Create PR for feat",
  worktreePath: "/w/feat",
  durationMs: 1500n,
  summary: "created pull request #4",
  url: "https://github.com/o/r/pull/4",
});

describe("gitops mapping", () => {
  it("recognizes a command result that is a GitOp", () => {
    expect(isGitOpResult(JSON.stringify({ id: "op-3", kind: "pr-create", title: "Create PR for feat", summary: "created pull request #4", output: "" }))).toBe(true);
    expect(isGitOpResult("")).toBe(false);
    expect(isGitOpResult('{"delivered":2}')).toBe(false);
    expect(isGitOpResult(toJsonString(ThreadSchema, create(ThreadSchema, { id: "s-1", name: "x" })))).toBe(false);
    expect(isGitOpResult("not json")).toBe(false);
  });

  it("recognizes a command failure that carries a GitOp", () => {
    const failed = create(GitOpSchema, { ...op, state: GitOpState.FAILED });
    expect(isGitOpFailure(new ConnectError("Push failed", Code.Unknown, undefined, [{ desc: GitOpSchema, value: failed }]))).toBe(true);
    expect(isGitOpFailure(new ConnectError("not available", Code.FailedPrecondition))).toBe(false);
    expect(isGitOpFailure(new Error("x"))).toBe(false);
  });
});
