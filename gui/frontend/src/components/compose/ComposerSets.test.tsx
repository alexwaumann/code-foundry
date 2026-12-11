// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { dismissNotice } from "@/lib/notify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceView } from "@/api/workspace";
import { Toaster } from "@/components/ui/sonner";
import { composeIn as storeComposeIn, composeLike, getDraft, updateDraft } from "@/stores/compose";
import { answerConfirm, useConfirmStore } from "@/stores/confirm";
import { useThreadsStore } from "@/stores/threads";
import { useUiStore } from "@/stores/ui";
import { useWorkspacesStore } from "@/stores/workspaces";
import { composeIn, openPicker, optionTexts, pickOption, pickStop, promptValue, seedComposer, send, settle } from "@/test/composerWorld";
import { SelectedComposer } from "@/test/SelectedComposer";
import { invocationsOf, lastInvocation } from "@/test/daemonFakes";
import { HOME_KEY } from "@/lib/compose";
import { addThreads, addWorkspace, CF, GP, thread } from "@/test/projectsWorld";
import { dropToasterTimers } from "@/test/toaster";

vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
vi.mock("@/api/project", async (orig) => ({ ...(await orig<typeof import("@/api/project")>()), ...(await import("@/test/composerFakes")).projectFakes }));
vi.mock("@/api/filesystem", async (orig) => ({ ...(await orig<typeof import("@/api/filesystem")>()), ...(await import("@/test/composerFakes")).filesystemFakes }));

const SHOP = "w-000000000001";

function workspace(id: string, name: string, members: string[], o: Partial<WorkspaceView> = {}): WorkspaceView {
  return { id, name, branch: "", members: members.map((projectId) => ({ projectId, worktreePath: "" })), createdAtMs: null, ...o };
}

function setWorkspaces(...ws: WorkspaceView[]): void {
  act(() => {
    useWorkspacesStore.setState({ byId: Object.fromEntries(ws.map((w) => [w.id, w])), order: ws.map((w) => w.id), loaded: true });
  });
}

const heading = () => screen.getByTestId("composer-heading").textContent;
/** The place box's name: the workspace's, the project's, "N projects", "No project", "Pick a project". */
const place = () => screen.getByTestId("composer-project-name").textContent;
const chips = () => screen.queryAllByTestId("composer-member");

/** Opens the heading's switcher and returns its list. */
async function openSwitcher(): Promise<HTMLElement> {
  act(() => {
    fireEvent.click(screen.getByTestId("composer-project-trigger"));
  });
  return await screen.findByTestId("composer-project-list");
}

async function clickRow(list: HTMLElement, selector: string): Promise<void> {
  const row = list.querySelector<HTMLElement>(selector);
  if (!row) throw new Error(`no row ${selector}`);
  act(() => {
    fireEvent.click(row);
  });
  await settle();
}

/** Toggles a project in Add project's multi-select list, then closes it. */
async function toggleProject(name: string): Promise<void> {
  const list = await openPicker("composer-add-project");
  await pickOption(list, name);
  act(() => {
    fireEvent.keyDown(list, { key: "Escape" });
  });
  await settle();
}

async function removeChip(name: string): Promise<void> {
  act(() => {
    fireEvent.click(screen.getByRole("button", { name: `Remove ${name}` }));
  });
  await settle();
}

const type = (key: string, text: string) => {
  act(() => {
    updateDraft(key, { text });
  });
};

dropToasterTimers(); // before the file's hooks: the Toaster mounts on fake timers

beforeEach(() => {
  seedComposer();
});

afterEach(() => {
  cleanup();
  act(() => {
    dismissNotice();
  });
  useConfirmStore.setState({ pending: null });
});

describe("a picked workspace's set (composer-fixes.spec.ts 1, 1b, 4)", () => {
  beforeEach(() => {
    setWorkspaces(workspace(SHOP, "shop", ["repo-cf", "repo-dot"]));
    composeIn("repo-cf");
  });

  it("a project taken out leaves the workspace; the last one out is the empty state; a project picked again is sent alone", async () => {
    render(<SelectedComposer />);
    await settle();
    await clickRow(await openSwitcher(), `[data-workspace="${SHOP}"]`);
    expect(place()).toBe("shop");
    expect(chips()).toHaveLength(2);
    expect(screen.getByTestId("composer-workspace").getAttribute("data-workspace")).toBe(SHOP);
    await removeChip("code-foundry");
    expect(screen.queryByTestId("composer-workspace")).toBeNull();
    expect(place()).toBe("dotfiles");

    // The last project out (a lone project has no chip: Add project's list toggles it).
    await toggleProject("dotfiles");
    expect(place()).toBe("Pick a project");
    expect(chips()).toHaveLength(0);
    expect(screen.getByTestId("composer-empty-note").textContent).toBe("Pick a project or a workspace to start the thread in.");
    expect(screen.queryByTestId("composer-worktree")).toBeNull();
    expect(screen.queryByTestId("composer-primary")).toBeNull();
    type("repo-cf", "Ship it");
    expect(screen.getByTestId("composer-send")).toHaveProperty("disabled", true);
    fireEvent.keyDown(screen.getByTestId("composer-input"), { key: "Enter" });
    await settle();
    expect(invocationsOf("thread.new")).toEqual([]);

    await toggleProject("ghostty-playground");
    expect(place()).toBe("ghostty-playground");
    expect(screen.getByTestId("composer-send")).toHaveProperty("disabled", false);
    await send();
    const args = lastInvocation("thread.new")?.args;
    expect(args).toMatchObject({ project: "repo-gp", prompt: "Ship it" });
    expect(args).not.toHaveProperty("workspace");
    expect(args).not.toHaveProperty("projects");
  });

  it("a project added leaves the workspace too; taken out again, the workspace is back; added and sent: the set, no workspace", async () => {
    render(<SelectedComposer />);
    await settle();
    await clickRow(await openSwitcher(), `[data-workspace="${SHOP}"]`);
    const list = await openPicker("composer-add-project");
    await pickOption(list, "ghostty-playground");
    expect(screen.queryByTestId("composer-workspace")).toBeNull();
    expect(place()).toBe("3 projects");
    await pickOption(list, "ghostty-playground");
    expect(screen.getByTestId("composer-workspace").getAttribute("data-workspace")).toBe(SHOP);
    expect(place()).toBe("shop");
    await pickOption(list, "ghostty-playground");
    type("repo-cf", "Ship it");
    await send();
    const args = lastInvocation("thread.new")?.args ?? {};
    expect(args).toMatchObject({ prompt: "Ship it" });
    expect(String(args.projects).split(",").sort()).toEqual(["repo-cf", "repo-dot", "repo-gp"]);
    expect(args).not.toHaveProperty("workspace");
  });

  it("cmd+N on a project with an empty draft starts from that project; a draft with text keeps its set and says which", async () => {
    setWorkspaces(workspace(SHOP, "shop", ["repo-gp", "repo-dot"]));
    render(<SelectedComposer />);
    await settle();
    await clickRow(await openSwitcher(), `[data-workspace="${SHOP}"]`);
    expect(place()).toBe("shop");
    act(() => {
      useUiStore.getState().select({ kind: "thread", id: "s-1" });
    });
    act(() => {
      storeComposeIn("repo-cf");
    });
    expect(place()).toBe("code-foundry");
    expect(screen.queryByTestId("composer-workspace")).toBeNull();

    await clickRow(await openSwitcher(), `[data-workspace="${SHOP}"]`);
    type("repo-cf", "Keep this");
    act(() => {
      useUiStore.getState().select({ kind: "thread", id: "s-1" });
    });
    act(() => {
      storeComposeIn("repo-cf");
    });
    expect(place()).toBe("shop");
    expect(promptValue()).toBe("Keep this");
  });
});

describe("a set without a git project (composer-fixes.spec.ts 3)", () => {
  it("one member: no fresh copies, the note, sent in place with its projects; a workspace without projects: its folder, no projects list", async () => {
    seedComposer({ "threads.default_worktree": "new" });
    setWorkspaces(workspace("w-folders", "folders", ["repo-wr"]), workspace("w-zero", "zero", [], { rootPath: "/Users/dev/zero" }));
    act(() => {
      useUiStore.getState().select({ kind: "compose", projectId: "repo-wr", workspaceId: "w-folders" });
    });
    const { unmount } = render(<SelectedComposer />);
    await settle();
    expect(place()).toBe("folders");
    // One member: singular.
    expect(screen.getByTestId("composer-worktree").textContent).toBe("Project folder");
    expect(screen.getByTestId("composer-nogit-note").textContent).toBe("No git repository in this set: it runs in place");
    const list = await openPicker("composer-worktree");
    expect(optionTexts(list)).toEqual(["Project folderEdits land in the project's checkout directly. One thread at a time is safest."]);
    act(() => {
      fireEvent.keyDown(list, { key: "Escape" });
    });
    type("ws:w-folders", "Tidy the notes");
    await send();
    expect(lastInvocation("thread.new")?.args).toMatchObject({ projects: "repo-wr", workspace: "w-folders", "new-worktree": "false" });
    unmount();

    act(() => {
      useUiStore.getState().select({ kind: "compose", projectId: "", workspaceId: "w-zero" });
    });
    render(<SelectedComposer />);
    await settle();
    expect(place()).toBe("zero");
    expect(screen.getByTestId("composer-nogit-note")).not.toBeNull();
    expect(screen.getByTestId("composer-worktree").textContent).toBe("Project folder");
    type("ws:w-zero", "Plan the next quarter");
    await send();
    expect(invocationsOf("thread.new")).toHaveLength(2);
    const args = lastInvocation("thread.new")?.args;
    expect(args).toMatchObject({ project: "workspace", workspace: "w-zero", "new-worktree": "false" });
    expect(args).not.toHaveProperty("projects");
    expect(screen.queryByTestId("composer-error")).toBeNull();
  });
});

describe("New thread on this branch (composer-fixes.spec.ts 2, 7, 8, 9, 14, 15)", () => {
  it("a like draft whose thread is removed becomes a plain draft with the text, and says so", async () => {
    render(<Toaster />);
    addThreads(thread("s-src", { name: "Src", projectId: "repo-gp", projectIds: ["repo-cf", "repo-gp"], worktreePath: GP, checkoutPaths: [{ projectId: "repo-cf", path: CF }, { projectId: "repo-gp", path: GP }] }));
    act(() => {
      composeLike("s-src");
    });
    render(<SelectedComposer />);
    await settle();
    expect(screen.getByTestId("composer").getAttribute("data-like")).toBe("s-src");
    type("like:s-src", "Carry on");
    act(() => {
      useThreadsStore.setState((s) => {
        const { "s-src": _gone, ...byId } = s.byId;
        return { byId, order: s.order.filter((id) => id !== "s-src") };
      });
    });
    await settle();
    expect(await screen.findByText("Src was removed, so this starts a new thread.")).not.toBeNull();
    expect(screen.getByTestId("composer").hasAttribute("data-like")).toBe(false);
    expect(place()).toBe("2 projects");
    expect(promptValue()).toBe("Carry on");
    expect(chips()).toHaveLength(2);
    expect(screen.getByTestId("composer-primary").textContent).toBe("ghostty-playground");
    expect(screen.getByTestId("composer-worktree").textContent).toBe("Project folders");
  });
});

describe("the heading's set picker (composer-switch.spec.ts)", () => {
  beforeEach(() => {
    seedComposer({ "threads.default_worktree": "new" });
    composeIn("repo-cf");
  });

  it("the current project checked, no hints; a project row is the whole set, the draft kept; sent as that project alone", async () => {
    render(<SelectedComposer />);
    await settle();
    const trigger = screen.getByTestId("composer-project-trigger");
    expect(trigger.getAttribute("aria-label")).toBe("Change projects: code-foundry");
    expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
    type("repo-cf", "Port the login form");
    await pickStop("composer-controls", "model", "Haiku 5.5");

    let list = await openSwitcher();
    expect(screen.getByPlaceholderText("Switch to a workspace or project…")).not.toBeNull();
    // No workspaces: no group heading; the same rows as cmd+N without the cmd+1..9 hints.
    expect(list.querySelectorAll("[cmdk-group-heading]")).toHaveLength(0);
    expect(list.querySelectorAll("[data-project]")).toHaveLength(5);
    expect(list.querySelectorAll('[data-slot="command-shortcut"]')).toHaveLength(0);
    expect(list.querySelector('[data-testid="project-source"]')?.textContent).toBe("alexwaumann/code-foundry · ~/src/code-foundry");
    expect(list.querySelector('[data-project="repo-cf"]')?.getAttribute("data-current")).toBe("true");
    expect(list.querySelector('[data-project="repo-cf"] [data-testid="picker-current"]')).not.toBeNull();
    expect(list.querySelectorAll("[data-current]")).toHaveLength(1);

    await clickRow(list, '[data-project="repo-gp"]');
    expect(screen.queryByTestId("composer-project-list")).toBeNull();
    expect(place()).toBe("ghostty-playground");
    expect(promptValue()).toBe("Port the login form");
    expect(screen.getByTestId("composer-controls").getAttribute("aria-label")).toMatch(/^Model: Haiku 5\.5,/);
    expect(chips()).toHaveLength(0);
    expect(screen.getByTestId("composer-worktree").textContent).toBe("Fresh copy");

    // A set of two: nothing checked (the set is not one row); the heading's project row still replaces it all.
    await toggleProject("code-foundry");
    expect(place()).toBe("2 projects");
    list = await openSwitcher();
    expect(list.querySelectorAll("[data-current]")).toHaveLength(0);
    await clickRow(list, '[data-project="repo-gp"]');
    expect(place()).toBe("ghostty-playground");
    expect(chips()).toHaveLength(0);
    await send();
    const args = lastInvocation("thread.new")?.args ?? {};
    expect(args).toMatchObject({ project: "repo-gp", "new-worktree": "true", model: "claude-haiku-5-5[1m]", prompt: "Port the login form" });
    expect(args.projects).toBeUndefined();
    // The draft was code-foundry's composer's: it is clear now.
    expect(getDraft("repo-cf").text).toBe("");
  });

  it("or work without a project moves the draft; the switcher has no No project row, and a project row moves it back", async () => {
    render(<SelectedComposer />);
    await settle();
    expect(heading()).toBe("What should we work on?");
    type("repo-cf", "Plan the week");
    expect((await openSwitcher()).querySelector('[data-testid="picker-no-project"]')).toBeNull();
    act(() => {
      fireEvent.keyDown(screen.getByLabelText("Filter projects"), { key: "Escape" });
    });
    await settle();

    act(() => {
      fireEvent.click(screen.getByTestId("composer-without-project"));
    });
    await settle();
    expect(heading()).toBe("What should we work on?");
    expect(place()).toBe("No project");
    expect(promptValue()).toBe("Plan the week");
    expect(screen.queryByTestId("composer-without-project")).toBeNull();
    expect(screen.getByTestId("composer-recents").textContent).toContain("or pick");

    const list = await openSwitcher();
    expect(list.querySelector('[data-testid="picker-no-project"]')).toBeNull();
    expect(list.querySelectorAll("[data-current]")).toHaveLength(0);
    await clickRow(list, '[data-project="repo-gp"]');
    expect(place()).toBe("ghostty-playground");
    expect(promptValue()).toBe("Plan the week");
    expect(getDraft("repo-cf").text).toBe("");
  });

  it("on No project, or pick offers the three places worked in last, most recent first, the registry after; one click moves the draft there", async () => {
    addWorkspace("shop", ["repo-cf", "repo-gp"], { id: SHOP });
    const ago = (min: number) => Date.now() - min * 60_000;
    act(() => {
      useThreadsStore.setState({ byId: {}, order: [] });
    });
    act(() => {
      addThreads(
        thread("t-old", { projectId: "repo-dot", lastActivityAtMs: ago(50) }),
        thread("t-ws", { projectId: "repo-cf", workspaceId: SHOP, lastActivityAtMs: ago(5) }),
        thread("t-sk", { projectId: "repo-sk", createdAtMs: ago(20), lastActivityAtMs: null }),
        thread("t-home", { projectId: "", lastActivityAtMs: ago(1) }),
        thread("t-gone", { projectId: "repo-gone", lastActivityAtMs: ago(1) }),
      );
    });
    act(() => {
      useUiStore.getState().select({ kind: "compose", projectId: "", noProject: true });
    });
    render(<SelectedComposer />);
    await settle();
    const recents = () => screen.getAllByTestId("composer-recent");
    expect(recents().map((b) => b.dataset.place)).toEqual([`ws:${SHOP}`, "repo-sk", "repo-dot"]);
    expect(recents().map((b) => b.textContent)).toEqual(["shop", "sketches", "dotfiles"]);
    const separators = screen.getByTestId("composer-recents").firstElementChild?.querySelectorAll('[aria-hidden="true"]');
    expect(Array.from(separators ?? [], (el) => el.textContent)).toEqual(["·", "·"]);
    type(HOME_KEY, "Sketch it");
    act(() => {
      fireEvent.click(recents()[1] as HTMLElement);
    });
    await settle();
    expect(place()).toBe("sketches");
    expect(promptValue()).toBe("Sketch it");
    expect(screen.getByTestId("composer-without-project")).not.toBeNull();
  });

  it("taking a project out asks first when the text has its tags; Cancel keeps both, Confirm drops its tags only", async () => {
    render(<SelectedComposer />);
    await settle();
    await toggleProject("sketches");
    const CFT = "[/deploy](cf-skill://repo-cf/deploy)";
    const SKT = "[/deploy](cf-skill://repo-sk/deploy)";
    const USER = "[/commit](cf-skill://~/commit)";
    type("repo-cf", `${CFT} ${SKT} ${USER} `);

    fireEvent.click(screen.getByRole("button", { name: "Remove code-foundry" }));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).not.toBeNull();
    });
    expect(useConfirmStore.getState().pending).toMatchObject({ title: "Remove code-foundry from the thread?", message: "1 reference to code-foundry in your text will be removed." });
    act(() => {
      answerConfirm(false);
    });
    await settle();
    expect(promptValue()).toBe(`${CFT} ${SKT} ${USER} `);
    expect(chips()).toHaveLength(2);

    fireEvent.click(screen.getByRole("button", { name: "Remove code-foundry" }));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).not.toBeNull();
    });
    act(() => {
      answerConfirm(true);
    });
    await settle();
    expect(place()).toBe("sketches");
    // sketches stays, so its tag stays; the user's skill always does.
    expect(promptValue()).toBe(`${SKT} ${USER}`);
  });

  it("without references, taking a project out asks nothing (composer-skills.spec.ts)", async () => {
    render(<SelectedComposer />);
    await settle();
    await toggleProject("sketches");
    await removeChip("sketches");
    expect(useConfirmStore.getState().pending).toBeNull();
    expect(chips()).toHaveLength(0);
  });
});
