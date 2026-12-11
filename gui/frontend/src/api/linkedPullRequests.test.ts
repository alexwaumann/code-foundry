import { create } from "@bufbuild/protobuf";
import { timestampFromMs } from "@bufbuild/protobuf/wkt";
import { describe, expect, it } from "vitest";
import { LinkedPullRequestRole, LinkedPullRequestSchema, ThreadSchema } from "@/gen/codefoundry/v1/thread_lifecycle_pb";
import { toThreadView } from "./threads";

describe("linked pull request mapping", () => {
  it("maps a review link's role, head and time, and a plain link's as none", () => {
    const t = toThreadView(
      create(ThreadSchema, {
        id: "s-1",
        linkedPullRequests: [
          create(LinkedPullRequestSchema, { slug: "o/r", number: 4, url: "https://github.com/o/r/pull/4", linkedAt: timestampFromMs(1000) }),
          create(LinkedPullRequestSchema, {
            slug: "o/r",
            number: 5,
            url: "https://github.com/o/r/pull/5",
            linkedAt: timestampFromMs(2000),
            role: LinkedPullRequestRole.REVIEW,
            reviewHeadSha: "abc1234",
            reviewedAt: timestampFromMs(3000),
          }),
        ],
      }),
    );
    expect(t.linkedPullRequests).toEqual([
      { slug: "o/r", number: 4, url: "https://github.com/o/r/pull/4", linkedAt: 1000, role: "none", reviewHeadSha: "", reviewedAt: null },
      { slug: "o/r", number: 5, url: "https://github.com/o/r/pull/5", linkedAt: 2000, role: "review", reviewHeadSha: "abc1234", reviewedAt: 3000 },
    ]);
  });
});
