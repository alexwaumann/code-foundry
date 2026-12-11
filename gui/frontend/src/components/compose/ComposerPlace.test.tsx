// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectView } from "@/api/project";
import type { ThreadView } from "@/api/threads";
import type { WorkspaceView } from "@/api/workspace";
import { draftKey } from "@/lib/compose";
import { updateDraft, useComposeStore } from "@/stores/compose";
import { useProjectsStore } from "@/stores/projects";
import { useThreadsStore } from "@/stores/threads";
import { useWorkspacesStore } from "@/stores/workspaces";
import { Composer } from "./Composer";

vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
vi.mock("@/api/project", async (orig) => ({ ...(await orig<typeof import("@/api/project")>()), listRefs: () => new Promise(() => undefined) }));
vi.mock("@/api/filesystem", async (orig) => ({ ...(await orig<typeof import("@/api/filesystem")>()), listSkills: () => new Promise(() => undefined) }));

/**
 * The new-thread composer's heading, place box and the line under it, per state
 * (composer-controls sketch v12): one question everywhere but "New thread on this branch".
 */

const project = (id: string): ProjectView => ({
  id,
  path: `/src/${id}`,
  name: id,
  defaultBranch: "main",
  githubSlug: "",
  remotes: [],
  git: true,
  worktrees: [{ projectId: id, path: `/src/${id}`, branch: "main", head: "abc", detached: false, isMain: true, status: { upstream: "", ahead: 0, behind: 0, staged: 0, modified: 0, untracked: 0, dirty: false, refreshedAtMs: null } }],
});

const shop: WorkspaceView = { id: "w-shop", name: "shop", branch: "", members: [{ projectId: "web", worktreePath: "" }, { projectId: "api", worktreePath: "" }], createdAtMs: null };

const like = {
  id: "t-like",
  name: "Fix login",
  projectId: "web",
  projectIds: ["web"],
  workspaceId: "",
  worktreePath: "/src/web",
  createdWorktree: true,
  branch: "fix-login",
  checkoutPaths: [{ projectId: "web", path: "/src/web" }],
  state: "disconnected",
  status: "idle",
  statusReason: "",
  archivedAtMs: null,
  snoozedUntilMs: null,
  createdAtMs: 1,
  lastActivityAtMs: 1,
} as unknown as ThreadView;

beforeEach(() => {
  useProjectsStore.setState({ byId: { web: project("web"), api: project("api") }, order: ["web", "api"], loaded: true });
  useWorkspacesStore.setState({ byId: { [shop.id]: shop }, order: [shop.id], loaded: true });
  useThreadsStore.setState({ byId: { [like.id]: like }, order: [like.id], loaded: true });
});

afterEach(() => {
  cleanup();
  useComposeStore.setState({ drafts: {}, refs: {}, preview: null });
});

const text = (id: string) => screen.queryByTestId(id)?.textContent ?? null;

describe("the composer's heading and place", () => {
  it.each<[string, () => void, string, string | null, "link" | "recents" | null]>([
    ["a project", () => render(<Composer projectId="web" />), "What should we work on?", "web", "link"],
    ["a workspace", () => render(<Composer projectId="" workspaceId={shop.id} />), "What should we work on?", "shop", "link"],
    [
      "two projects, no workspace",
      () => {
        updateDraft(draftKey({ kind: "project", projectId: "web" }), { projects: ["web", "api"] });
        render(<Composer projectId="web" />);
      },
      "What should we work on?",
      "2 projects",
      "link",
    ],
    [
      "an emptied set",
      () => {
        updateDraft(draftKey({ kind: "workspace", workspaceId: shop.id }), { projects: [], workspace: "" });
        render(<Composer projectId="" workspaceId={shop.id} />);
      },
      "What should we work on?",
      "Pick a project",
      "link",
    ],
    ["No project", () => render(<Composer projectId="" noProject />), "What should we work on?", "No project", "recents"],
    ["New thread on this branch", () => render(<Composer projectId="" likeThreadId={like.id} />), "What's next on fix-login?", null, null],
  ])("%s", (_name, mount, heading, box, line) => {
    mount();
    expect(text("composer-heading")).toBe(heading);
    expect(text("composer-project-name")).toBe(box);
    expect(screen.queryByTestId("composer-without-project") !== null).toBe(line === "link");
    expect(screen.queryByTestId("composer-recents") !== null).toBe(line === "recents");
    if (line === "link") expect(text("composer-without-project")).toBe("or work without a project");
  });

  it.each<[string, () => void, string | null]>([
    ["a project: its initials", () => render(<Composer projectId="api" />), "AP"],
    ["a workspace: the workspace mark", () => render(<Composer projectId="" workspaceId={shop.id} />), ""],
    ["No project: the house", () => render(<Composer projectId="" noProject />), ""],
  ])("the box's badge for %s", (_name, mount, initials) => {
    mount();
    const trigger = screen.getByTestId("composer-project-trigger");
    // The badge is the first child, before the name, hidden from the accessible name.
    const badge = trigger.firstElementChild;
    expect(badge?.getAttribute("aria-hidden")).toBe("true");
    expect(badge?.textContent).toBe(initials);
    expect(trigger.getAttribute("aria-label")).toBe(`Change projects: ${text("composer-project-name") ?? ""}`);
  });

  it("an emptied set has no badge, its name muted", () => {
    updateDraft(draftKey({ kind: "workspace", workspaceId: shop.id }), { projects: [], workspace: "" });
    render(<Composer projectId="" workspaceId={shop.id} />);
    const trigger = screen.getByTestId("composer-project-trigger");
    expect(trigger.firstElementChild?.getAttribute("data-testid")).toBe("composer-project-name");
    expect(screen.getByTestId("composer-project-name").className).toContain("text-cf-text-muted");
  });

  it("Tab order: the box, then the line, then the chips row, then the prompt", () => {
    render(<Composer projectId="web" />);
    const stops = [...screen.getByTestId("composer-body").querySelectorAll<HTMLElement>("[data-compose-stop]")].map((el) => el.dataset.testid);
    expect(stops.slice(0, 3)).toEqual(["composer-project-trigger", "composer-without-project", "composer-add-project"]);
  });

  it("on No project the recents follow the box", () => {
    render(<Composer projectId="" noProject />);
    const stops = [...screen.getByTestId("composer-body").querySelectorAll<HTMLElement>("[data-compose-stop]")].map((el) => el.dataset.testid);
    expect(stops.slice(0, 3)).toEqual(["composer-project-trigger", "composer-recent", "composer-recent"]);
  });
});
