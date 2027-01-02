import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Code, ConnectError } from "@connectrpc/connect";
import { Toaster } from "@/components/ui/sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dropToasterTimers } from "@/test/toaster";

vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
vi.mock("@/api/gh", async (orig) => ({ ...(await orig<typeof import("@/api/gh")>()), ...(await import("@/test/daemonFakes")).ghFakes }));
vi.mock("@/api/worktreeDetail", async (orig) => ({ ...(await orig<typeof import("@/api/worktreeDetail")>()), ...(await import("@/test/daemonFakes")).detailFakes }));
vi.mock("@/api/addProject", async (orig) => ({ ...(await orig<typeof import("@/api/addProject")>()), ...(await import("@/test/addProjectFakes")).addProjectApiFakes }));
vi.mock("@/api/filesystem", async (orig) => ({ ...(await orig<typeof import("@/api/filesystem")>()), ...(await import("@/test/addProjectFakes")).filesystemFakes }));
vi.mock("@/api/publish", async (orig) => ({ ...(await orig<typeof import("@/api/publish")>()), ...(await import("@/test/addProjectFakes")).publishFakes }));
// This window's events stream, which a caller's ask names.
vi.mock("@/api/events", async (orig) => ({ ...(await orig<typeof import("@/api/events")>()), currentClientId: () => "w1" }));

const { ConfirmDialog } = await import("@/components/confirm/ConfirmDialog");
const { AppDialogOutlet } = await import("@/components/dialog/AppDialogOutlet");
const { resetPublishOwnersCache } = await import("@/components/publish/usePublishOwners");
const { ProjectsPage } = await import("@/components/projects/ProjectsPage");
const { daemon, invocationsOf, lastInvocation, resetDaemon } = await import("@/test/daemonFakes");
const { fakeDaemon, GH_NAME_TAKEN, PROJECTS, resetAddProjectFakes } = await import("@/test/addProjectFakes");
const { addWorkspace, removeProject, seedWorld, texts, updateProject } = await import("@/test/projectsWorld");
const { openAddProject, presentAskedAddProject } = await import("./openAddProject");
const { openPublishDialog, presentAskedPublish } = await import("@/components/publish/openPublishDialog");
const { useProjectsStore } = await import("@/stores/projects");
const { useUiStore } = await import("@/stores/ui");
const { useWorkspacesStore } = await import("@/stores/workspaces");

/**
 * The Add Project dialog (project.add's presenter: New with the refused publish's step, On this
 * Mac with the folder-of-repos step, GitHub) and the Publish to GitHub dialog, against fakes of the mock daemon's folder
 * tree, GitHub and owners (src/test/addProjectFakes.ts). e2e keeps the palette entry points
 * and the chevron's hover CSS.
 */

const dialog = () => screen.getByTestId("add-project-dialog");
const localInput = () => screen.getByTestId<HTMLInputElement>("add-project-local-input");
const message = () => screen.getByTestId("add-project-local-message");
const entry = (name: string) => document.querySelector<HTMLElement>(`[data-testid="path-entry"][data-entry-name="${name}"]`);
const page = () => screen.getByTestId("projects-page");
const register = () => fakeDaemon.calls.filter((c) => c.startsWith("register "));
const github = () => fakeDaemon.calls.filter((c) => /^(search|lookup|clone) /.test(c));

async function settle(ms = 0) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

async function nextFrame() {
  await act(async () => {
    await new Promise((r) => requestAnimationFrame(() => { r(null); }));
  });
}

function clickBackdrop() {
  const backdrop = document.querySelector('[data-slot="dialog-overlay"]') as HTMLElement;
  fireEvent.pointerDown(backdrop, { button: 0 });
  fireEvent.click(backdrop);
}

/** The page behind (to see what a new project opens) and the dialog, opened on a tab. */
async function open(tab: "new" | "local" | "github" = "local", repo?: string) {
  render(
    <>
      <ProjectsPage />
      <ConfirmDialog />
      <AppDialogOutlet />
    </>,
  );
  act(() => {
    openAddProject(tab, repo ? { repo } : {});
  });
  await settle();
  await nextFrame();
}

/** Types into the On this Mac input (what follows "~/") and waits for its listing. */
async function typePath(text: string) {
  fireEvent.change(localInput(), { target: { value: text } });
  await settle(200);
}

/** Clicks a folder in the listing once it shows (the listing is debounced). */
async function clickEntry(name: string) {
  await waitFor(() => {
    expect(entry(name)).not.toBeNull();
  });
  fireEvent.click(entry(name) as HTMLElement);
  await settle(200);
}

function enter(el: HTMLElement) {
  fireEvent.keyDown(el, { key: "Enter" });
}

/** ⌘Enter: the dialog's main button, or in the path's list the row it highlights. */
function cmdEnter(el: HTMLElement) {
  fireEvent.keyDown(el, { key: "Enter", metaKey: true });
}

/** The page shows the project just added, by name (e2e's expectProjectRevealed). */
async function expectRevealed(name: string) {
  await waitFor(() => {
    expect(page().getAttribute("data-page")).toBe("project");
  });
  expect(screen.getByTestId("page-name").textContent).toBe(name);
}

/** Opens the publish picker's owner menu and picks one. */
async function pickOwner(login: string) {
  fireEvent.pointerDown(screen.getByTestId("publish-owner"), { button: 0, ctrlKey: false, pointerType: "mouse" });
  fireEvent.click(document.querySelector(`[data-testid="publish-owner-option"][data-login="${login}"]`) as HTMLElement);
  await settle();
  expect(screen.getByTestId("publish-owner").getAttribute("data-owner")).toBe(login);
}

/** Opens the Who can see it menu. */
async function openVisibilities() {
  fireEvent.pointerDown(screen.getByTestId("publish-visibility"), { button: 0, ctrlKey: false, pointerType: "mouse" });
  await settle();
  return screen.getByTestId("publish-visibility-menu");
}

/** The offered visibilities, in order (their names), and the selected one. */
async function expectVisibilities(offered: string[], selected: string) {
  expect(screen.getByTestId("publish-visibility").getAttribute("data-value")).toBe(selected);
  const menu = await openVisibilities();
  const items = within(menu).getAllByRole("menuitem");
  expect(items.map((r) => r.querySelector("span > span")?.textContent)).toEqual(offered);
  expect(items.filter((r) => r.hasAttribute("data-checked")).map((r) => r.getAttribute("data-testid"))).toEqual([`publish-visibility-${selected}`]);
  fireEvent.keyDown(menu, { key: "Escape" });
  await settle();
}

/** Picks a visibility from the Who can see it menu. */
async function pickVisibility(v: string) {
  const menu = await openVisibilities();
  fireEvent.click(within(menu).getByTestId(`publish-visibility-${v}`));
  await settle();
  expect(screen.getByTestId("publish-visibility").getAttribute("data-value")).toBe(v);
}

/** The daemon's project.new, project.publish, project.delete and workspace.new (mock/create.ts, mock/world.ts). */
function fakeProjectCommands() {
  daemon.handlers.set("project.new", (inv) => {
    const name = inv.args.name ?? "";
    const id = `repo-${name}`;
    if (useProjectsStore.getState().byId[id]) throw new ConnectError(`${PROJECTS}/${name} already exists`, Code.AlreadyExists);
    fakeDaemon.onAdded({ id, path: `${PROJECTS}/${name}`, name, defaultBranch: "main", githubSlug: "", remotes: [], git: true, worktrees: [] });
    return { message: "", resultJson: JSON.stringify({ id, name, path: `${PROJECTS}/${name}` }) };
  });
  daemon.handlers.set("project.publish", (inv) => {
    if ((inv.args.name ?? "").toLowerCase() === "taken") throw new ConnectError(GH_NAME_TAKEN, Code.Unknown);
    updateProject(inv.args.project ?? "", (p) => ({ ...p, remotes: ["origin"], githubSlug: `${inv.args.owner ?? ""}/${inv.args.name ?? ""}` }));
    return { message: `Published to ${inv.args.owner ?? ""}/${inv.args.name ?? ""}`, resultJson: "" };
  });
  daemon.handlers.set("project.delete", (inv) => {
    if (inv.args.untouched === "true" && inv.args.project === "repo-touched") throw new ConnectError(`${PROJECTS}/touched holds notes.md, so it stays where it is`, Code.FailedPrecondition);
    removeProject(inv.args.project ?? "");
    return { message: "", resultJson: "" };
  });
  daemon.handlers.set("workspace.new", (inv) => {
    if (inv.args.root === "~/mixed") throw new ConnectError("could not add 1 of 2 repositories in /Users/dev/mixed (broken: permission denied)", Code.FailedPrecondition);
    // The repositories inside become projects; a name taken gets " 2" (the daemon's rules).
    for (const n of ["api", "docs-site", "web"]) fakeDaemon.onAdded({ id: `repo-${n}`, path: `/Users/dev/product/${n}`, name: n, defaultBranch: "main", githubSlug: "", remotes: [], git: true, worktrees: [] });
    const taken = Object.values(useWorkspacesStore.getState().byId).some((w) => w.name === "product");
    const w = addWorkspace(taken ? "product 2" : "product", ["repo-api", "repo-docs-site", "repo-web"], { root: "/Users/dev/product" });
    return { message: "", resultJson: JSON.stringify({ id: w.id, name: w.name }) };
  });
}

dropToasterTimers(); // before the file's hooks: the Toaster mounts on fake timers

beforeEach(() => {
  resetDaemon();
  resetAddProjectFakes();
  resetPublishOwnersCache();
  seedWorld();
  fakeProjectCommands();
  // A project the daemon adds arrives in the store (its project event).
  fakeDaemon.onAdded = (p) => {
    act(() => {
      useProjectsStore.setState((s) => ({ byId: { ...s.byId, [p.id]: p }, order: [...s.order, p.id] }));
    });
  };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the Add Project dialog", () => {
  it("its tabs are New, On this Mac, GitHub; it opens on On this Mac with the path focused; Escape closes it", async () => {
    await open();
    expect(within(screen.getByTestId("add-project-tabs")).getAllByRole("tab").map((t) => t.textContent)).toEqual(["New", "On this Mac", "GitHub"]);
    expect(dialog().getAttribute("data-tab")).toBe("local");
    expect(within(dialog()).getByRole("tab", { selected: true }).textContent).toContain("On this Mac");
    // No × where there are buttons, and no key hints.
    expect(within(dialog()).queryByRole("button", { name: "Close" })).toBeNull();
    expect(screen.queryByTestId("add-project-local-message")).toBeNull();
    expect(document.activeElement).toBe(localInput());
    // No Wails host: no folder picker.
    expect(screen.queryByTestId("pick-directory")).toBeNull();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await settle();
    expect(screen.queryByTestId("add-project-dialog")).toBeNull();
    // Nothing was invoked: the dialog is the GUI presentation of project.add.
    expect(daemon.invocations.filter((i) => i.name.startsWith("project."))).toEqual([]);
  });

  it("opened on GitHub or New, that tab is selected and its input focused", async () => {
    await open("github");
    expect(within(dialog()).getByRole("tab", { selected: true }).textContent).toContain("GitHub");
    expect(document.activeElement).toBe(screen.getByTestId("add-project-github-input"));
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await settle();
    act(() => {
      openAddProject("new");
    });
    await settle();
    await nextFrame();
    expect(dialog().getAttribute("data-tab")).toBe("new");
    expect(document.activeElement).toBe(screen.getByTestId("add-project-new-name"));
  });
});

describe("the On this Mac tab", () => {
  it("⌘Enter with nothing typed asks for a path; Tab completes; plain Enter adds nothing, ⌘Enter adds with project.add, and the new project opens", async () => {
    await open();
    cmdEnter(localInput());
    await settle();
    expect(message().textContent).toContain("Type a folder path");
    expect(dialog()).toBeTruthy();

    await typePath("src/ne");
    expect(screen.getAllByTestId("path-entry")).toHaveLength(1);
    fireEvent.keyDown(localInput(), { key: "Tab" });
    await settle(200);
    expect(localInput().value).toBe("src/new-app/");
    expect(screen.getAllByTestId("path-entry")[0]?.getAttribute("data-entry-name")).toBe("api");
    enter(localInput());
    await settle();
    expect(register()).toEqual([]);
    cmdEnter(localInput());
    await settle();
    expect(screen.queryByTestId("add-project-dialog")).toBeNull();
    // project.add with the path (registerProject), the trailing slash dropped, and no other command.
    expect(register()).toEqual(["register ~/src/new-app"]);
    expect(daemon.invocations.filter((i) => i.name.startsWith("project."))).toEqual([]);
    await expectRevealed("new-app");
  });

  it("closed while it adds, the project it added still opens", async () => {
    let add!: () => void;
    fakeDaemon.registerWaits = new Promise((r) => {
      add = r;
    });
    await open();
    await typePath("src/new-app");
    cmdEnter(localInput());
    await settle();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await settle();
    expect(screen.queryByTestId("add-project-dialog")).toBeNull();
    add();
    await expectRevealed("new-app");
  });

  it("a click opens a folder and adds nothing; a highlighted folder is what Enter adds", async () => {
    await open();
    await settle(200);
    expect(entry("src")).not.toBeNull();
    // No "Add ~/..." row, and no folder highlighted until the keyboard or the mouse moves there.
    expect(within(dialog()).queryByText(/^Add ~\//)).toBeNull();
    expect(screen.getByTestId("add-project-local-typed").className).toContain("hidden");
    expect(document.querySelector('[data-testid="path-entry"][data-selected="true"]')).toBeNull();

    // A click opens the folder (clearing an error), and adds nothing.
    cmdEnter(localInput());
    await settle();
    expect(message().textContent).toContain("Type a folder path");
    await clickEntry("src");
    expect(localInput().value).toBe("src/");
    expect(localInput().getAttribute("data-path")).toBe("~/src/");
    expect(document.activeElement).toBe(localInput());
    expect(screen.queryByTestId("add-project-local-message")).toBeNull();
    expect(entry("new-app")).not.toBeNull();

    // An already added folder opens the same way.
    expect(entry("code-foundry")?.textContent).toContain("already added");
    await clickEntry("code-foundry");
    expect(localInput().getAttribute("data-path")).toBe("~/src/code-foundry/");
    expect(entry("docs")).not.toBeNull();
    expect(dialog()).toBeTruthy();
    expect(register()).toEqual([]);

    // Enter on a highlighted folder adds that folder.
    await typePath("src/");
    expect(entry("Website")).not.toBeNull();
    fireEvent.keyDown(localInput(), { key: "End" });
    expect(entry("Website")?.getAttribute("data-selected")).toBe("true");
    enter(localInput());
    await settle();
    expect(screen.queryByTestId("add-project-dialog")).toBeNull();
    expect(register()).toEqual(["register ~/src/Website"]);
  });

  it("a highlighted folder: / descends into it, Tab descends, Enter adds it", async () => {
    await open();
    await typePath("Documents/");
    expect(entry("Projects")).not.toBeNull();
    fireEvent.keyDown(localInput(), { key: "ArrowDown" });
    expect(entry("Projects")?.getAttribute("data-selected")).toBe("true");
    fireEvent.keyDown(localInput(), { key: "/" });
    await settle(200);
    expect(localInput().value).toBe("Documents/Projects/");
    expect(entry("side-project")?.getAttribute("data-git")).toBe("true");

    fireEvent.keyDown(localInput(), { key: "ArrowDown" });
    fireEvent.keyDown(localInput(), { key: "Tab" });
    await settle(200);
    expect(localInput().value).toBe("Documents/Projects/side-project/");

    await typePath("Documents/Projects/");
    expect(entry("side-project")).not.toBeNull();
    fireEvent.keyDown(localInput(), { key: "ArrowDown" });
    enter(localInput());
    await settle();
    expect(screen.queryByTestId("add-project-dialog")).toBeNull();
    expect(register()).toEqual(["register ~/Documents/Projects/side-project"]);
    await expectRevealed("side-project");
  });

  it("after a click, ⌘Enter adds the typed path (not a folder in its listing), and so does the button", async () => {
    await open();
    await settle(200);
    await clickEntry("Documents");
    expect(localInput().value).toBe("Documents/");
    expect(entry("Projects")).not.toBeNull();
    expect(document.querySelector('[data-testid="path-entry"][data-selected="true"]')).toBeNull();
    cmdEnter(localInput());
    await settle();
    expect(screen.queryByTestId("add-project-dialog")).toBeNull();
    expect(register()).toEqual(["register ~/Documents"]);

    act(() => {
      openAddProject();
    });
    await settle(200);
    await clickEntry("src");
    await clickEntry("Notebook");
    expect(localInput().getAttribute("data-path")).toBe("~/src/Notebook/");
    expect(dialog()).toBeTruthy();
    fireEvent.click(screen.getByTestId("add-project-local-submit"));
    await settle();
    expect(screen.queryByTestId("add-project-dialog")).toBeNull();
    expect(register()).toEqual(["register ~/Documents", "register ~/src/Notebook"]);
  });

  it("a folder that does not exist is refused in place; a folder inside a project opens that project", async () => {
    await open();
    await typePath("src/Notebook");
    cmdEnter(localInput());
    await settle();
    expect(screen.queryByTestId("add-project-dialog")).toBeNull();
    await expectRevealed("Notebook");

    act(() => {
      openAddProject();
    });
    await settle();
    await typePath("src/nope");
    cmdEnter(localInput());
    await settle();
    expect(message().textContent).toContain("/Users/dev/src/nope: no such file or directory");
    expect(dialog()).toBeTruthy();

    // Inside an added repository: the daemon answers that repository.
    await typePath("src/code-foundry/src");
    cmdEnter(localInput());
    await settle();
    expect(screen.queryByTestId("add-project-dialog")).toBeNull();
    expect(register().at(-1)).toBe("register ~/src/code-foundry/src");
    await expectRevealed("code-foundry");
  });
});

describe("On this Mac: a folder of repos", () => {
  const step = () => screen.getByTestId("add-project-choice-step");
  const add = () => screen.getByTestId<HTMLButtonElement>("add-project-choice-add");

  async function askAbout(path: string) {
    await open();
    await typePath(path);
    cmdEnter(localInput());
    await settle();
    await nextFrame();
    return screen.getByTestId("add-project-choice");
  }

  it("asks in a step of its own; As a workspace is picked and has the focus; Add takes it and the workspace's page shows", async () => {
    const choice = await askAbout("product");
    expect(dialog().getAttribute("data-step")).toBe("folder");
    expect(step().getAttribute("data-shown")).toBe("true");
    expect(screen.getByTestId("add-project-choice-heading").textContent).toBe("~/product has 3 repositories inside");
    const asWorkspace = screen.getByTestId("add-project-as-workspace");
    expect(asWorkspace.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("add-project-as-project").getAttribute("aria-checked")).toBe("false");
    expect(screen.getByTestId("add-project-as-workspace-line").textContent).toBe("The 3 repositories become projects. This folder holds their shared instructions and skills.");
    expect(screen.getByTestId("add-project-as-project-line").textContent).toBe("No git features for the repositories inside.");
    expect(document.activeElement).toBe(asWorkspace);
    expect([...step().querySelectorAll("[data-slot=dialog-button]")].map((b) => b.textContent)).toEqual(["Back", "Cancel", "Add"]);
    // The tabs make way; nothing is added yet.
    expect(localInput().closest("[inert]")).not.toBeNull();
    expect(choice.getAttribute("data-repos")).toBe("3");
    expect(register()).toEqual([]);

    // ⌘Enter on the picked choice presses Add.
    cmdEnter(asWorkspace);
    await settle();
    expect(screen.queryByTestId("add-project-dialog")).toBeNull();
    expect(invocationsOf("workspace.new").map((i) => i.args)).toEqual([{ root: "~/product" }]);
    await waitFor(() => {
      expect(page().getAttribute("data-page")).toBe("workspace");
    });
    expect(screen.getByTestId("page-name").textContent).toBe("product");
    expect(screen.getByTestId("workspace").getAttribute("data-rooted")).toBe("true");
    expect(screen.getByTestId("workspace-folder").getAttribute("data-default")).toBe("true");
    expect(texts(document, "member-name")).toEqual(["api", "docs-site", "web"]);
    expect(document.activeElement).toBe(screen.getByTestId("projects-list"));
    // Back on the index, its row is there with the others.
    const id = page().getAttribute("data-workspace") ?? "";
    fireEvent.click(screen.getByTestId("projects-crumb"));
    expect(document.querySelector(`[data-nav-key="ws:${id}"]`)).not.toBeNull();

    // Again: the dialog adds it the same way (the daemon names it "product 2").
    act(() => {
      openAddProject();
    });
    await settle();
    await typePath("product/");
    cmdEnter(localInput());
    await settle();
    fireEvent.click(add());
    await settle();
    expect(screen.queryByTestId("add-project-dialog")).toBeNull();
    expect(invocationsOf("workspace.new").map((i) => i.args)).toEqual([{ root: "~/product" }, { root: "~/product" }]);
    await waitFor(() => {
      expect(screen.getByTestId("page-name").textContent).toBe("product 2");
    });
  });

  it("As one project adds the folder as one plain project", async () => {
    await askAbout("product");
    fireEvent.click(screen.getByTestId("add-project-as-project"));
    fireEvent.click(add());
    await settle();
    expect(screen.queryByTestId("add-project-dialog")).toBeNull();
    expect(register()).toEqual(["register ~/product"]);
    expect(invocationsOf("workspace.new")).toEqual([]);
    await expectRevealed("product");
  });

  it("Back returns to the path as typed; a plain folder and a repository add at once", async () => {
    await askAbout("product");
    fireEvent.click(screen.getByTestId("add-project-choice-back"));
    await settle();
    expect(dialog().getAttribute("data-step")).toBe("tabs");
    expect(localInput().value).toBe("product");
    expect(document.activeElement).toBe(localInput());
    await typePath("product/notes");
    cmdEnter(localInput());
    await settle();
    expect(screen.queryByTestId("add-project-dialog")).toBeNull();
    expect(register()).toEqual(["register ~/product/notes"]);

    act(() => {
      openAddProject();
    });
    await settle();
    await typePath("src/new-app");
    cmdEnter(localInput());
    await settle();
    expect(screen.queryByTestId("add-project-dialog")).toBeNull();
    expect(register()).toEqual(["register ~/product/notes", "register ~/src/new-app"]);
    expect(invocationsOf("workspace.new")).toEqual([]);
  });

  it("a repository that cannot be added shows the daemon's error above the buttons", async () => {
    await askAbout("mixed");
    expect(screen.getByTestId("add-project-choice-heading").textContent).toBe("~/mixed has 2 repositories inside");
    fireEvent.click(add());
    await settle();
    expect(screen.getByTestId("add-project-choice-error").textContent).toContain("could not add 1 of 2 repositories in /Users/dev/mixed (broken: permission denied)");
    expect(dialog()).toBeTruthy();
    expect(add().disabled).toBe(false);
  });

  it("Escape goes back to the path as typed; ⌘Enter asks again; Escape twice closes the dialog", async () => {
    await askAbout("product");
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await settle();
    expect(dialog()).toBeTruthy();
    expect(dialog().getAttribute("data-step")).toBe("tabs");
    expect(screen.queryByTestId("add-project-choice")).toBeNull();
    expect(localInput().value).toBe("product");
    expect(document.activeElement).toBe(localInput());
    cmdEnter(localInput());
    await settle();
    await nextFrame();
    expect(screen.getByTestId("add-project-choice")).toBeTruthy();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await settle();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await settle();
    expect(screen.queryByTestId("add-project-dialog")).toBeNull();
    expect(invocationsOf("workspace.new")).toEqual([]);
  });
});

describe("the GitHub tab", () => {
  const input = () => screen.getByTestId<HTMLInputElement>("add-project-github-input");
  const go = (text: string) => {
    fireEvent.change(input(), { target: { value: text } });
    enter(input());
  };
  const results = () => within(screen.getByTestId("add-project-github-results")).getAllByTestId("add-project-github-result");
  const result = (slug: string) => results().find((r) => r.getAttribute("data-slug") === slug) as HTMLElement;
  const picked = () => results().filter((r) => r.hasAttribute("data-picked")).map((r) => r.getAttribute("data-slug"));
  const clone = () => screen.getByTestId<HTMLButtonElement>("add-project-clone");
  const dest = () => screen.getByTestId("add-project-clone-dest").textContent;

  it("Enter looks up owner/repo and URLs, which come picked; bad input is refused without a request", async () => {
    await open("github");
    expect(within(dialog()).getByRole("tab", { selected: true }).querySelector("svg")).not.toBeNull();
    // Typing sends nothing; nothing picked, nothing to clone.
    fireEvent.change(input(), { target: { value: "alexwaumann/dotfiles" } });
    expect(screen.queryByTestId("add-project-github-results")).toBeNull();
    expect(clone().disabled).toBe(true);
    expect(github()).toEqual([]);
    enter(input());
    await settle();
    expect(picked()).toEqual(["alexwaumann/dotfiles"]);
    expect(github()).toEqual(["lookup alexwaumann/dotfiles"]);
    expect(dest()).toBe("Goes in ~/.code-foundry/projects/alexwaumann/dotfiles");
    expect(clone().disabled).toBe(false);
    expect(clone().textContent).toBe("Clone");

    // A URL in any case comes back in GitHub's spelling.
    go("https://github.com/OCTO-ORG/hello-world.git");
    await settle();
    expect(picked()).toEqual(["octo-org/Hello-World"]);

    go("octo-org/nope");
    await settle();
    expect(screen.getByTestId("add-project-github-message").textContent).toBe("No repository octo-org/nope on GitHub, or you cannot see it.");
    expect(clone().disabled).toBe(true);

    for (const [text, msg] of [
      ["git@github.com:alexwaumann/dotfiles.git", "SSH URLs are not supported"],
      ["https://gitlab.com/a/b", "Only github.com repositories are supported"],
    ] as const) {
      go(text);
      await settle();
      expect(screen.getByTestId("add-project-github-error").textContent).toContain(msg);
    }
    expect(github()).toEqual(["lookup alexwaumann/dotfiles", "lookup OCTO-ORG/hello-world", "lookup octo-org/nope"]);
  });

  it("opened with a repository (project.add with ask), it is filled in, looked up and picked, and Clone waits for the click; the next opening starts empty", async () => {
    await open("github", "alexwaumann/dotfiles");
    expect(input().value).toBe("alexwaumann/dotfiles");
    expect(picked()).toEqual(["alexwaumann/dotfiles"]);
    expect(clone().disabled).toBe(false);
    expect(github()).toEqual(["lookup alexwaumann/dotfiles"]);
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await settle();
    act(() => {
      openAddProject("github");
    });
    await settle();
    expect(input().value).toBe("");
    expect(github()).toEqual(["lookup alexwaumann/dotfiles"]);
  });

  it("search, pick a result, clone with progress (the input locked meanwhile), and open the new project; cloned once, a lookup offers the folder", async () => {
    await open("github");
    go("octo");
    await settle();
    expect(github()).toEqual(["search octo"]);
    expect(results()).toHaveLength(4);
    expect(picked()).toEqual([]);
    expect(result("octo-org/legacy-api").textContent).toContain("archived");
    expect(result("octo-org/already-here").textContent).toContain("already cloned");

    // A click picks a result; another click picks another.
    fireEvent.click(result("octo-org/legacy-api"));
    expect(picked()).toEqual(["octo-org/legacy-api"]);
    fireEvent.click(result("octo-org/Hello-World"));
    expect(picked()).toEqual(["octo-org/Hello-World"]);
    expect(dest()).toBe("Goes in ~/.code-foundry/projects/octo-org/Hello-World");
    fireEvent.click(clone());
    await settle();
    expect(clone().textContent).toBe("Cloning…");
    // A new lookup would cancel the clone: the input is locked while it runs.
    expect(input().disabled).toBe(true);
    expect(screen.getAllByTestId("add-project-clone-line")[0]?.textContent).toBe("Cloning into '/Users/dev/.code-foundry/projects/octo-org/Hello-World'...");
    await waitFor(() => {
      expect(screen.queryByTestId("add-project-dialog")).toBeNull();
    });
    await expectRevealed("Hello-World");

    // Cloned once: the next lookup says so and offers the existing folder.
    act(() => {
      openAddProject("github");
    });
    await settle();
    go("octo-org/hello-world");
    await settle();
    expect(screen.getByTestId("add-project-clone-exists")).toBeTruthy();
    expect(clone().textContent).toBe("Add folder");
  });

  it("a failed clone shows its progress and gh's error, and can be cloned again", async () => {
    await open("github");
    go("octo-org/fail");
    await settle();
    fireEvent.click(clone());
    await waitFor(() => {
      expect(screen.getByTestId("add-project-clone-error").textContent).toContain("fatal: early EOF");
    });
    const lines = within(screen.getByTestId("add-project-clone-progress")).getAllByTestId("add-project-clone-line");
    expect(lines.map((l) => l.textContent)).toEqual(["Cloning into '/Users/dev/.code-foundry/projects/octo-org/fail'...", "remote: Enumerating objects: 128, done.", "Receiving objects:  46% (59/128)"]);
    expect(lines.at(-1)?.getAttribute("data-transient")).toBe("true");
    await waitFor(() => {
      expect(clone().textContent).toBe("Clone again");
      expect(input().disabled).toBe(false);
    });
    expect(dialog()).toBeTruthy();
  });

  it("an existing destination is added as a folder instead", async () => {
    await open("github");
    go("octo-org/already-here");
    await settle();
    expect(screen.getByTestId("add-project-clone-exists")).toBeTruthy();
    cmdEnter(input());
    await settle();
    expect(screen.queryByTestId("add-project-dialog")).toBeNull();
    expect(register()).toEqual([`register ${PROJECTS}/octo-org/already-here`]);
    await expectRevealed("already-here");
  });
});

describe("the New tab", () => {
  const name = () => screen.getByTestId<HTMLInputElement>("add-project-new-name");
  const create = () => screen.getByTestId<HTMLButtonElement>("add-project-create");
  const publishBox = () => screen.getByTestId("add-project-new-publish");

  async function openNew() {
    await open("new");
    expect(dialog().getAttribute("data-tab")).toBe("new");
    expect(document.activeElement).toBe(name());
  }

  it("the name is checked as typed, a refused one never reaches the daemon; Create makes the project and opens it; the same name again is refused", async () => {
    await openNew();
    expect(create().disabled).toBe(true);
    expect(screen.getByTestId("add-project-new-dest").textContent).toBe("~/.code-foundry/projects/<name>");
    const refused: [string, string][] = [
      [".hidden", "cannot start with"],
      ["a/b", "letters, digits"],
      ["two words", "letters, digits"],
    ];
    for (const [bad, why] of refused) {
      fireEvent.change(name(), { target: { value: bad } });
      expect(screen.getByTestId("add-project-new-error").textContent).toContain(why);
    }
    // Plain Enter in the name sends nothing; ⌘Enter presses Create, which the bad name stops.
    enter(name());
    cmdEnter(name());
    await settle();
    expect(screen.getByTestId("add-project-new-error")).toBeTruthy();
    expect(invocationsOf("project.new")).toEqual([]);

    fireEvent.change(name(), { target: { value: "my-app" } });
    expect(screen.queryByTestId("add-project-new-error")).toBeNull();
    expect(screen.getByTestId("add-project-new-dest").textContent).toBe("~/.code-foundry/projects/my-app");
    expect(create().textContent).toBe("Create project");
    fireEvent.click(create());
    await settle();
    expect(screen.queryByTestId("add-project-dialog")).toBeNull();
    await expectRevealed("my-app");
    expect(lastInvocation("project.new")?.args).toEqual({ name: "my-app" });
    expect(lastInvocation("project.publish")).toBeUndefined();

    act(() => {
      openAddProject("new");
    });
    await settle();
    fireEvent.change(name(), { target: { value: "my-app" } });
    cmdEnter(name());
    await settle();
    expect(screen.getByTestId("add-project-new-error").textContent).toContain(`${PROJECTS}/my-app already exists`);
    expect(dialog()).toBeTruthy();
  });

  it("with publish: the viewer's account first with Public and Private; octo-org offers Public and Internal and starts on Internal", async () => {
    await openNew();
    fireEvent.change(name(), { target: { value: "octo-app" } });
    fireEvent.click(publishBox());
    await settle();
    expect(screen.getByTestId("publish-owner").getAttribute("data-owner")).toBe("dev");
    await expectVisibilities(["Public", "Private"], "public");
    expect(screen.queryByTestId("publish-visibility-hint")).toBeNull();
    await pickOwner("octo-org");
    await expectVisibilities(["Public", "Internal"], "internal");
    expect(screen.queryByTestId("publish-visibility-hint")).toBeNull();
    expect(create().textContent).toBe("Create and publish");
    fireEvent.click(create());
    await settle();
    expect(screen.queryByTestId("add-project-dialog")).toBeNull();
    await expectRevealed("octo-app");
    expect(lastInvocation("project.publish")?.args).toEqual({ project: "repo-octo-app", owner: "octo-org", name: "octo-app", visibility: "internal" });
    expect(daemon.invocations.map((i) => i.name).filter((n) => n.startsWith("project."))).toEqual(["project.new", "project.publish"]);
  });

  it("an organization whose policy is unknown offers all three on Public; a choice the next owner allows survives, one it does not falls back", async () => {
    await openNew();
    fireEvent.change(name(), { target: { value: "acme-tool" } });
    fireEvent.click(publishBox());
    await settle();
    await pickOwner("acme");
    await expectVisibilities(["Public", "Internal", "Private"], "public");
    expect(screen.getByTestId("publish-visibility-hint").textContent).toContain("does not show acme's repository policy");
    await pickVisibility("private");
    await pickOwner("octo-org");
    await expectVisibilities(["Public", "Internal"], "internal");
    await pickVisibility("public");
    await pickOwner("acme");
    expect(screen.getByTestId("publish-visibility").getAttribute("data-value")).toBe("public");
    await pickVisibility("internal");
    fireEvent.click(create());
    await settle();
    expect(screen.queryByTestId("add-project-dialog")).toBeNull();
    expect(lastInvocation("project.publish")?.args).toMatchObject({ owner: "acme", visibility: "internal" });
  });

  /** Picks in a menu of the refused step's publish picker (the New tab's, hidden, has the same). */
  async function pickInStep(menu: string, option: string) {
    fireEvent.pointerDown(within(screen.getByTestId("add-project-refused-step")).getByTestId(menu), { button: 0, ctrlKey: false, pointerType: "mouse" });
    await settle();
    fireEvent.click(document.querySelector(option) as HTMLElement);
    await settle();
  }

  /** Opens New with the publish step, creates `project` and lets its publish be refused (the project exists, not kept yet). */
  async function refusedPublish(project = "taken") {
    await openNew();
    fireEvent.change(name(), { target: { value: project } });
    fireEvent.click(publishBox());
    await settle();
    // The project's own name is what GitHub refuses ("taken"): "touched" tries "taken" on GitHub.
    if (project !== "taken") {
      daemon.handlers.set("project.publish", () => {
        throw new ConnectError(GH_NAME_TAKEN, Code.Unknown);
      });
    }
    fireEvent.click(create());
    await settle();
    await nextFrame();
    expect(dialog().getAttribute("data-step")).toBe("refused");
    expect(screen.getByTestId("add-project-new").getAttribute("data-created")).toBe(`repo-${project}`);
  }

  it("a refused publish is a step of its own: another name can be tried, and Keep it on this Mac closes on the project", async () => {
    await refusedPublish();
    expect(screen.getByTestId("add-project-refused-step").getAttribute("data-shown")).toBe("true");
    expect(screen.getByTestId("publish-error").textContent).toBe(`Not published: ${GH_NAME_TAKEN}`);
    expect(screen.getByTestId("add-project-refused-path").textContent).toBe("~/.code-foundry/projects/taken");
    // On a line of its own: the folders before the name give way when it does not fit, the name stays.
    expect([...screen.getByTestId("add-project-refused-path").children].map((c) => c.textContent)).toEqual(["~/.code-foundry/projects/", "taken"]);
    expect(screen.getByTestId<HTMLInputElement>("add-project-refused-name").value).toBe("taken");
    expect(document.activeElement).toBe(screen.getByTestId("add-project-refused-name"));
    // What was tried comes along.
    expect(within(screen.getByTestId("add-project-refused-step")).getByTestId("publish-owner").getAttribute("data-owner")).toBe("dev");
    expect([...screen.getByTestId("add-project-refused-step").querySelectorAll("[data-slot=dialog-button]")].map((b) => b.textContent)).toEqual([
      "Delete folder",
      "Keep it on this Mac",
      "Publish",
    ]);

    cmdEnter(screen.getByTestId("add-project-refused-name"));
    await settle();
    expect(screen.getByTestId("publish-error").textContent).toBe(`Not published: ${GH_NAME_TAKEN}`);
    expect(invocationsOf("project.new")).toHaveLength(1);
    expect(invocationsOf("project.publish")).toHaveLength(2);

    fireEvent.click(screen.getByTestId("add-project-keep-local"));
    await settle();
    expect(screen.queryByTestId("add-project-dialog")).toBeNull();
    expect(invocationsOf("project.delete")).toEqual([]);
    await expectRevealed("taken");

    // A new opening starts with nothing made.
    act(() => {
      openAddProject("new");
    });
    await settle();
    expect(dialog().getAttribute("data-step")).toBe("tabs");
    expect(screen.getByTestId("add-project-new").getAttribute("data-created")).toBe("");
  });

  it("published under another name, the dialog closes on the project", async () => {
    await refusedPublish();
    fireEvent.change(screen.getByTestId("add-project-refused-name"), { target: { value: "taken-2" } });
    fireEvent.click(screen.getByTestId("add-project-republish"));
    await settle();
    expect(screen.queryByTestId("add-project-dialog")).toBeNull();
    expect(lastInvocation("project.publish")?.args).toEqual({ project: "repo-taken", owner: "dev", name: "taken-2", visibility: "public" });
    await expectRevealed("taken");
  });

  it("Delete folder deletes at once, only what the dialog made, and says so", async () => {
    render(<Toaster />);
    await refusedPublish();
    fireEvent.click(screen.getByTestId("add-project-delete-folder"));
    await settle();
    expect(screen.queryByTestId("confirm-dialog")).toBeNull();
    expect(screen.queryByTestId("add-project-dialog")).toBeNull();
    expect(daemon.invocations.map((i) => i.name).filter((n) => n.startsWith("project."))).toEqual(["project.new", "project.publish", "project.delete"]);
    expect(lastInvocation("project.delete")).toMatchObject({ args: { project: "repo-taken", untouched: "true" }, confirmed: true });
    expect(useProjectsStore.getState().byId["repo-taken"]).toBeUndefined();
    expect(await screen.findByText("Deleted taken")).toBeTruthy();
  });

  it("a folder with more in it than the dialog made stays, and the step says why", async () => {
    await refusedPublish("touched");
    fireEvent.click(screen.getByTestId("add-project-delete-folder"));
    await settle();
    expect(screen.getByTestId("add-project-delete-error").textContent).toBe(`The folder stays: ${PROJECTS}/touched holds notes.md, so it stays where it is`);
    expect(dialog()).toBeTruthy();
    expect(useProjectsStore.getState().byId["repo-touched"]).toBeTruthy();
    expect(screen.getByTestId<HTMLButtonElement>("add-project-keep-local").disabled).toBe(false);
  });

  it.each([
    ["the name", async () => {
      fireEvent.change(screen.getByTestId("add-project-refused-name"), { target: { value: "taken-2" } });
      await settle();
    }],
    ["the owner", () => pickInStep("publish-owner", '[data-testid="publish-owner-option"][data-login="acme"]')],
    ["who can see it", () => pickInStep("publish-visibility", '[data-testid="publish-visibility-private"]')],
  ])("an edit of %s drops GitHub's refusal: the line in its place says only that the project is not published", async (_what, edit) => {
    await refusedPublish();
    expect(screen.getByTestId("publish-error").textContent).toBe(`Not published: ${GH_NAME_TAKEN}`);
    await edit();
    expect(screen.queryByTestId("publish-error")).toBeNull();
    const line = screen.getByTestId("add-project-unpublished");
    expect(line.textContent).toBe("Not published.");
    expect(line.nextElementSibling?.getAttribute("data-slot")).toBe("dialog-buttons");
    expect(screen.getByTestId("add-project-refused-path").textContent).toBe("~/.code-foundry/projects/taken");
  });

  it("an edit leaves a folder that stayed said: that is about the folder, not what Publish sends", async () => {
    await refusedPublish("touched");
    fireEvent.click(screen.getByTestId("add-project-delete-folder"));
    await settle();
    fireEvent.change(screen.getByTestId("add-project-refused-name"), { target: { value: "touched-2" } });
    expect(screen.getByTestId("add-project-delete-error").textContent).toBe(`The folder stays: ${PROJECTS}/touched holds notes.md, so it stays where it is`);
  });

  it.each([
    ["Escape", () => { fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" }); }],
    ["a click outside", clickBackdrop],
  ])("%s after a refused publish keeps the project, with no question", async (_how, close) => {
    await refusedPublish();
    close();
    await settle();
    expect(screen.queryByTestId("confirm-dialog")).toBeNull();
    expect(screen.queryByTestId("add-project-dialog")).toBeNull();
    expect(invocationsOf("project.delete")).toEqual([]);
    await expectRevealed("taken");
  });

  it("opened again while a create runs, the one open stays as it is, and cannot close until it is done", async () => {
    const created = daemon.handlers.get("project.new");
    let answer!: () => void;
    daemon.handlers.set(
      "project.new",
      (inv) =>
        new Promise((resolve) => {
          answer = () => {
            resolve(created?.(inv) as never);
          };
        }),
    );
    const cancel = () => screen.getByTestId<HTMLButtonElement>("add-project-new-cancel");
    await openNew();
    fireEvent.change(name(), { target: { value: "taken" } });
    fireEvent.click(publishBox());
    await settle();
    fireEvent.click(create());
    await settle();
    expect(create().textContent).toBe("Creating…");
    expect(cancel().disabled).toBe(true);
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    clickBackdrop();
    await settle();
    expect(create().textContent).toBe("Creating…");

    // The same dialog opened again is busy: the one open keeps its create.
    act(() => {
      openAddProject("local");
    });
    await settle();
    expect(dialog().getAttribute("data-tab")).toBe("new");
    expect(create().textContent).toBe("Creating…");

    // Its create answers, and its publish is refused: the step shows in the same dialog.
    answer();
    await settle();
    expect(invocationsOf("project.publish")).toHaveLength(1);
    expect(screen.getByTestId("add-project-new").getAttribute("data-created")).toBe("repo-taken");
    expect(dialog().getAttribute("data-step")).toBe("refused");
  });
});

describe("what it shows once something is added, and what a caller that waits hears", () => {
  const answers = () => invocationsOf("dialog.answered").map((i) => i.args);
  async function asked(params: Record<string, string>) {
    render(
      <>
        <ProjectsPage />
        <AppDialogOutlet />
        <Toaster />
      </>,
    );
    act(() => {
      presentAskedAddProject({ id: "d1", window: "w1", ...params });
    });
    await settle();
    await nextFrame();
  }

  it("a caller's ask: the window stays where it is, a toast says what was added, and the caller hears it once", async () => {
    await asked({});
    await typePath("src/new-app");
    cmdEnter(localInput());
    await settle();
    expect(screen.queryByTestId("add-project-dialog")).toBeNull();
    expect(screen.getByText("Added new-app")).toBeTruthy();
    expect(page().getAttribute("data-page")).toBe("index");
    const id = Object.values(useProjectsStore.getState().byId).find((p) => p.name === "new-app")?.id ?? "";
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "done", value: `project:${id}` }]);
  });

  it("closed while On this Mac adds, then added: the caller hears what was added, and the toast says it", async () => {
    let add!: () => void;
    fakeDaemon.registerWaits = new Promise((r) => {
      add = r;
    });
    await asked({});
    await typePath("src/new-app");
    cmdEnter(localInput());
    await settle();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await settle();
    expect(screen.queryByTestId("add-project-dialog")).toBeNull();
    // Its run answers the caller, not the close.
    expect(answers()).toEqual([]);
    add();
    await settle();
    expect(screen.getByText("Added new-app")).toBeTruthy();
    expect(page().getAttribute("data-page")).toBe("index");
    const id = Object.values(useProjectsStore.getState().byId).find((p) => p.name === "new-app")?.id ?? "";
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "done", value: `project:${id}` }]);
  });

  it("closed while On this Mac adds, then refused: the caller hears the refusal, and a toast says it", async () => {
    let add!: () => void;
    fakeDaemon.registerWaits = new Promise((r) => {
      add = r;
    });
    await asked({});
    await typePath("src/nope");
    cmdEnter(localInput());
    await settle();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await settle();
    expect(answers()).toEqual([]);
    add();
    await settle();
    const why = "stat /Users/dev/src/nope: no such file or directory";
    expect(screen.getByText("Could not add the folder")).toBeTruthy();
    expect(screen.getByText(why)).toBeTruthy();
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "refused", value: why }]);
  });

  describe("On this Mac refused while it shows", () => {
    const why = "stat /Users/dev/src/nope: no such file or directory";
    async function refusedAdd() {
      await asked({});
      await typePath("src/nope");
      cmdEnter(localInput());
      await settle();
      expect(screen.getByTestId("add-project-local-message").textContent).toBe(why);
      expect(answers()).toEqual([]);
    }

    it("then closed: the caller hears the refusal that it showed", async () => {
      await refusedAdd();
      fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
      await settle();
      expect(screen.queryByTestId("add-project-dialog")).toBeNull();
      expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "refused", value: why }]);
    });

    it("then the path edited, which takes the refusal away, then closed: the user's no", async () => {
      await refusedAdd();
      fireEvent.change(localInput(), { target: { value: "src/nope2" } });
      expect(screen.queryByTestId("add-project-local-message")).toBeNull();
      fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
      await settle();
      expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "declined" }]);
    });
  });

  it("the folder step refused while it shows, then the other choice picked: the refusal goes, and a close is the user's no", async () => {
    await asked({});
    await typePath("mixed");
    cmdEnter(localInput());
    await settle();
    await nextFrame();
    fireEvent.click(screen.getByTestId("add-project-choice-add"));
    await settle();
    expect(screen.getByTestId("add-project-choice-error").textContent).toContain("could not add 1 of 2 repositories");
    fireEvent.click(screen.getByTestId("add-project-as-project"));
    expect(screen.queryByTestId("add-project-choice-error")).toBeNull();
    fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    await settle();
    expect(screen.queryByTestId("add-project-dialog")).toBeNull();
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "declined" }]);
  });

  it("a folder of repositories added as a workspace: the caller hears the workspace", async () => {
    await asked({});
    await typePath("product");
    cmdEnter(localInput());
    await settle();
    await nextFrame();
    fireEvent.click(screen.getByTestId("add-project-choice-add"));
    await settle();
    expect(screen.queryByTestId("add-project-dialog")).toBeNull();
    const w = Object.values(useWorkspacesStore.getState().byId).find((x) => x.name === "product");
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "done", value: `workspace:${w?.id ?? ""}` }]);
  });

  it("closed by the user: declined; asked again while it shows: busy, and the one open stays as the user left it", async () => {
    await asked({ tab: "github", repo: "alexwaumann/dotfiles" });
    expect(dialog().getAttribute("data-tab")).toBe("github");
    act(() => {
      presentAskedAddProject({ id: "d2", window: "w1", tab: "new" });
    });
    await settle();
    expect(answers()).toEqual([{ dialog: "d2", window: "w1", answer: "busy" }]);
    expect(dialog().getAttribute("data-tab")).toBe("github");
    expect(screen.getByTestId<HTMLInputElement>("add-project-github-input").value).toBe("alexwaumann/dotfiles");
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await settle();
    expect(screen.queryByTestId("add-project-dialog")).toBeNull();
    expect(answers()).toEqual([
      { dialog: "d2", window: "w1", answer: "busy" },
      { dialog: "d1", window: "w1", answer: "declined" },
    ]);
  });

  it("a clone tells the caller that its work started, and the project it added is the answer", async () => {
    await asked({ tab: "github", repo: "alexwaumann/dotfiles" });
    fireEvent.click(screen.getByTestId("add-project-clone"));
    await settle(50);
    expect(answers()[0]).toEqual({ dialog: "d1", window: "w1", answer: "started" });
    await waitFor(() => {
      expect(screen.queryByTestId("add-project-dialog")).toBeNull();
    });
    expect(answers().map((a) => a.answer)).toEqual(["started", "done"]);
  });
});

describe("the Publish to GitHub dialog", () => {
  it.each(["success", "failure"])("blocks dismissal while busy; opened again, the one open stays as it is, until its %s", async (outcome) => {
    let finish!: () => void;
    daemon.handlers.set("project.publish", () => new Promise((resolve, reject) => {
      finish = () => {
        if (outcome === "success") resolve({ message: "", resultJson: "" });
        else reject(new ConnectError("refused"));
      };
    }));
    render(<><AppDialogOutlet /><Toaster /></>);
    act(() => { openPublishDialog("repo-sk"); });
    await settle();
    fireEvent.click(screen.getByTestId("publish-submit"));
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveProperty("disabled", true);
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    clickBackdrop();
    await settle();
    expect(screen.getByTestId("publish-submit").textContent).toBe("Publishing…");
    // The same dialog opened again is busy: the one open keeps its project and its run.
    act(() => { openPublishDialog("repo-dot"); });
    await settle();
    expect(screen.getByTestId("publish-dialog").getAttribute("data-project")).toBe("repo-sk");
    expect(screen.getByTestId("publish-submit").textContent).toBe("Publishing…");
    expect(invocationsOf("project.publish")).toHaveLength(1);
    finish();
    await settle();
    if (outcome === "success") {
      expect(screen.queryByTestId("publish-dialog")).toBeNull();
      expect(screen.getByText("Published sketches")).toBeTruthy();
    } else {
      expect(screen.getByTestId("publish-error").textContent).toContain("refused");
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await settle();
      expect(screen.queryByTestId("publish-dialog")).toBeNull();
    }
  });

  it("opens for sketches from the index row: its name, the viewer's account, Public; a refusal keeps it; published, the row no longer offers it", async () => {
    render(
      <>
        <ProjectsPage />
        <AppDialogOutlet />
      </>,
    );
    await settle();
    fireEvent.click(within(document.querySelector('[data-nav-key="p:repo-sk"]') as HTMLElement).getByTestId("index-publish"));
    await settle();
    const pub = screen.getByTestId("publish-dialog");
    expect(pub.getAttribute("data-project")).toBe("repo-sk");
    expect(screen.getByTestId<HTMLInputElement>("publish-name").value).toBe("sketches");
    expect(screen.getByTestId("publish-owner").getAttribute("data-owner")).toBe("dev");
    await expectVisibilities(["Public", "Private"], "public");
    expect(screen.getByTestId("publish-project").textContent).toBe("sketches");

    // A refusal (the name is taken on GitHub) shows the daemon's words and keeps the dialog.
    fireEvent.change(screen.getByTestId("publish-name"), { target: { value: "taken" } });
    fireEvent.click(screen.getByTestId("publish-submit"));
    await settle();
    expect(screen.getByTestId("publish-error").textContent).toBe(GH_NAME_TAKEN);
    expect(screen.getByTestId("publish-dialog")).toBeTruthy();
    expect(screen.getByTestId("publish-submit").textContent).toBe("Publish");

    fireEvent.change(screen.getByTestId("publish-name"), { target: { value: "sketchbook" } });
    await pickOwner("acme");
    await pickVisibility("private");
    fireEvent.click(screen.getByTestId("publish-submit"));
    await settle();
    expect(screen.queryByTestId("publish-dialog")).toBeNull();
    expect(lastInvocation("project.publish")?.args).toEqual({ project: "repo-sk", owner: "acme", name: "sketchbook", visibility: "private" });
    // Published: origin on GitHub, so the row no longer offers it.
    expect(within(document.querySelector('[data-nav-key="p:repo-sk"]') as HTMLElement).queryByTestId("index-publish")).toBeNull();
  });

  it("for a caller's ask: what it gave filled in; its publish answers, a refusal and then a close answers with that refusal", async () => {
    const answers = () => invocationsOf("dialog.answered").map((i) => i.args);
    render(<AppDialogOutlet />);
    act(() => { presentAskedPublish({ id: "d1", window: "w1", project: "repo-sk", owner: "dev", name: "taken", visibility: "private" }); });
    await settle();
    expect(screen.getByTestId<HTMLInputElement>("publish-name").value).toBe("taken");
    fireEvent.click(screen.getByTestId("publish-submit"));
    await settle();
    expect(screen.getByTestId("publish-error").textContent).toBe(GH_NAME_TAKEN);
    expect(lastInvocation("project.publish")?.args).toMatchObject({ project: "repo-sk", owner: "dev", name: "taken", visibility: "private", dialog: "d1", window: "w1" });
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await settle();
    expect(screen.queryByTestId("publish-dialog")).toBeNull();
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "refused", value: GH_NAME_TAKEN }]);

    act(() => { presentAskedPublish({ id: "d2", window: "w1", project: "repo-sk" }); });
    await settle();
    fireEvent.click(screen.getByTestId("publish-submit"));
    await settle();
    expect(screen.queryByTestId("publish-dialog")).toBeNull();
    expect(lastInvocation("project.publish")?.args).toMatchObject({ dialog: "d2", window: "w1" });
    // The run was the answer: nothing more is said.
    expect(answers()).toHaveLength(1);
  });

  it("for a caller's ask: a refusal, then the name edited: the refusal goes, and a close is the user's no", async () => {
    const answers = () => invocationsOf("dialog.answered").map((i) => i.args);
    render(<AppDialogOutlet />);
    act(() => { presentAskedPublish({ id: "d1", window: "w1", project: "repo-sk", owner: "dev", name: "taken", visibility: "private" }); });
    await settle();
    fireEvent.click(screen.getByTestId("publish-submit"));
    await settle();
    expect(screen.getByTestId("publish-error").textContent).toBe(GH_NAME_TAKEN);
    fireEvent.change(screen.getByTestId("publish-name"), { target: { value: "taken-2" } });
    expect(screen.queryByTestId("publish-error")).toBeNull();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await settle();
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "declined" }]);
  });

  it("for a caller's ask: its project removed by something else while it shows: it closes, and the caller hears that the project went", async () => {
    const answers = () => invocationsOf("dialog.answered").map((i) => i.args);
    render(<AppDialogOutlet />);
    act(() => { presentAskedPublish({ id: "d1", window: "w1", project: "repo-sk" }); });
    await settle();
    expect(screen.getByTestId("publish-dialog")).toBeTruthy();
    act(() => {
      useProjectsStore.setState((s) => ({ byId: Object.fromEntries(Object.entries(s.byId).filter(([id]) => id !== "repo-sk")), order: s.order.filter((id) => id !== "repo-sk") }));
    });
    await settle();
    expect(screen.queryByTestId("publish-dialog")).toBeNull();
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "gone", value: "the project was removed while its dialog was open" }]);
    expect(invocationsOf("project.publish")).toHaveLength(0);
  });

  it("opens for a project only; Escape closes it", async () => {
    render(<AppDialogOutlet />);
    expect(openPublishDialog("repo-nope")).toBe(false);
    act(() => {
      openPublishDialog("repo-sk");
    });
    await settle();
    expect(screen.getByTestId("publish-dialog").getAttribute("data-project")).toBe("repo-sk");
    expect(texts(document, "publish-project")).toEqual(["sketches"]);
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await settle();
    expect(screen.queryByTestId("publish-dialog")).toBeNull();
  });
});

// Keep the selection a test starts from out of the next one.
afterEach(() => {
  useUiStore.setState({ selection: { kind: "view", name: "projects" } } as never);
});
