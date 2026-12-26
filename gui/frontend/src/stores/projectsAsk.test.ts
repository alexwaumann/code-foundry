import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { layoutOf, pane, row, seedLayout, space, tab } from "@/test/shellLayout";

// What the tidy writes, as the tab's params after the update.
const written = vi.hoisted(() => [] as { id: string; params: Record<string, string> }[]);
const now = vi.hoisted(() => ({ params: {} as Record<string, Readonly<Record<string, string>>> }));
vi.mock("@/shell/host", () => ({
  setTabParams: (_: string, id: string, fn: (old: Readonly<Record<string, string>>) => Record<string, string>) => {
    written.push({ id, params: fn(now.params[id] ?? {}) });
  },
}));

const { startProjectsAskTidy } = await import("./projectsAsk");
const { resetLayout } = await import("./layout");

const ASKED = { project: "r1", worktree: "/wt/x" };

/** Main: a thread and the Projects tab in one pane, `active` on top; Review: one PR list. */
function layout(projects: Record<string, string>, active: string, current = "sp-a", rev = 1) {
  now.params = { "t-p": projects };
  const l = layoutOf(
    [
      space(row("s-r", [pane("p-1", [tab("t-a", "thread", "s-1"), tab("t-p", "projects", "", { params: projects })], active)]), "p-1", { id: "sp-a", name: "Main" }),
      space(pane("p-9", [tab("t-x", "prs")]), "p-9", { id: "sp-b", name: "Review" }),
    ],
    rev,
  );
  return { ...l, currentSpaceId: current };
}

let stop: () => void = () => undefined;

beforeEach(() => {
  written.length = 0;
  resetLayout();
});

afterEach(() => {
  stop();
  resetLayout();
});

describe("the row project.open --worktree asked a Projects tab for", () => {
  it("is taken out of a tab off screen when the window starts, whatever the page did: a restart is past the ask", async () => {
    await seedLayout(layout(ASKED, "t-a"));
    stop = startProjectsAskTidy();
    expect(written).toEqual([{ id: "t-p", params: { project: "r1" } }]);
  });

  it("stays on a tab on screen when the window starts, which may be another window's still to show it, until the tab leaves the screen", async () => {
    await seedLayout(layout(ASKED, "t-p"));
    stop = startProjectsAskTidy();
    expect(written).toEqual([]);
    await seedLayout(layout(ASKED, "t-a", "sp-a", 2));
    expect(written).toEqual([{ id: "t-p", params: { project: "r1" } }]);
  });

  it("is taken out when the first layout arrives after the start", async () => {
    stop = startProjectsAskTidy();
    expect(written).toEqual([]);
    await seedLayout(layout(ASKED, "t-a"));
    expect(written).toEqual([{ id: "t-p", params: { project: "r1" } }]);
  });

  it("stays while its tab is on screen, and goes once the tab leaves it, so going back does not bring it back", async () => {
    await seedLayout(layout({ project: "r1" }, "t-p"));
    stop = startProjectsAskTidy();
    await seedLayout(layout(ASKED, "t-p", "sp-a", 2));
    await seedLayout(layout(ASKED, "t-p", "sp-a", 3));
    expect(written).toEqual([]);
    await seedLayout(layout(ASKED, "t-a", "sp-a", 4));
    expect(written).toEqual([{ id: "t-p", params: { project: "r1" } }]);
  });

  it("goes when another space is shown", async () => {
    await seedLayout(layout({}, "t-p"));
    stop = startProjectsAskTidy();
    await seedLayout(layout(ASKED, "t-p", "sp-a", 2));
    await seedLayout(layout(ASKED, "t-p", "sp-b", 3));
    expect(written).toEqual([{ id: "t-p", params: { project: "r1" } }]);
  });

  it("waits for a tab that is not on screen yet: the ask is for when it is", async () => {
    await seedLayout(layout({}, "t-a"));
    stop = startProjectsAskTidy();
    await seedLayout(layout(ASKED, "t-a", "sp-a", 2));
    await seedLayout(layout(ASKED, "t-a", "sp-b", 3));
    expect(written).toEqual([]);
    await seedLayout(layout(ASKED, "t-p", "sp-a", 4));
    expect(written).toEqual([]);
  });

  it("is the page's to clear first: a tab whose page cleared it is left alone", async () => {
    await seedLayout(layout({}, "t-p"));
    stop = startProjectsAskTidy();
    await seedLayout(layout(ASKED, "t-p", "sp-a", 2));
    await seedLayout(layout({ project: "r1" }, "t-p", "sp-a", 3));
    await seedLayout(layout({ project: "r1" }, "t-a", "sp-a", 4));
    expect(written).toEqual([]);
  });
});
