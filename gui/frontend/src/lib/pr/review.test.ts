// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { PrNeedView } from "@/api/gh";
import { reviewVisible } from "./review";

describe("reviewVisible", () => {
  /** What the daemon says the pull request needs of the viewer: a review, for this reason. */
  const asked = (reason: PrNeedView["reason"]): PrNeedView[] => [{ kind: "review", reason, pushedSince: false }];
  it.each([
    { name: "write, open", write: true, state: "open", needs: [], want: true },
    { name: "read, open", write: false, state: "open", needs: [], want: false },
    { name: "write, merged", write: true, state: "merged", needs: [], want: false },
    { name: "write, closed", write: true, state: "closed", needs: [], want: false },
    { name: "read, the viewer's review requested", write: false, state: "open", needs: asked("requested"), want: true },
    { name: "read, asked through a team", write: false, state: "open", needs: asked("team"), want: true },
    { name: "read, reviewed before and changed since: not asked", write: false, state: "open", needs: asked("new-commits"), want: false },
    { name: "read, requested, but merged", write: false, state: "merged", needs: asked("requested"), want: false },
  ] as const)("$name → $want", ({ write, state, needs, want }) => {
    expect(reviewVisible({ viewerCanUpdate: write, pullRequest: { state, needs: [...needs] } })).toBe(want);
  });
});
