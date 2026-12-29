import { expect, it } from "bun:test";
import { linksPullRequest, spaceThreads } from "../src/threads";

const pane = (...tabs: { kind: string; threadId?: string }[]) => ({ tabs, children: [] });
const split = (...children: ReturnType<typeof pane>[]) => ({ tabs: [], children });

it("lists the threads with a tab in the space on screen, in the panes' order, each once", () => {
  const layout = {
    currentSpaceId: "sp-1",
    spaces: [
      { id: "sp-0", root: pane({ kind: "thread", threadId: "s-other" }) },
      { id: "sp-1", root: split(
        pane({ kind: "thread", threadId: "s-b" }, { kind: "pullrequest", threadId: "s-linked" }, { kind: "thread", threadId: "s-a" }),
        split(pane({ kind: "terminal" }, { kind: "thread", threadId: "s-b" }), pane({ kind: "thread", threadId: "s-c" })),
      ) },
      { id: "sp-2" },
    ],
  };
  expect(spaceThreads(layout)).toEqual(["s-b", "s-a", "s-c"]);
  expect(spaceThreads({ ...layout, currentSpaceId: "sp-2" })).toEqual([]);
  expect(spaceThreads(undefined)).toEqual([]);
});

it("finds the pull request among a thread's links in any case", () => {
  const target = { repo: "Owner/Repo", number: 7 };
  expect(linksPullRequest([{ repo: "owner/repo", number: 7 }], target)).toBe(true);
  expect(linksPullRequest([{ repo: "owner/repo", number: 8 }, { repo: "owner/other", number: 7 }], target)).toBe(false);
  expect(linksPullRequest(undefined, target)).toBe(false);
});
