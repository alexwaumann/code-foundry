import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
vi.mock("@/api/gh", async (orig) => ({ ...(await orig<typeof import("@/api/gh")>()), ...(await import("@/test/daemonFakes")).ghFakes }));
vi.mock("@/api/worktreeDetail", async (orig) => ({ ...(await orig<typeof import("@/api/worktreeDetail")>()), ...(await import("@/test/daemonFakes")).detailFakes }));
vi.mock("@/api/layout", async (orig) => (await import("@/test/fakeLayout")).fakeLayoutApi(await orig()));
vi.mock("@/api/gitops", async (orig) => ({ ...(await orig<typeof import("@/api/gitops")>()), ...(await import("@/test/cardFakes")).cardGitopsFakes }));
// This window's events stream, which a caller's ask names.
vi.mock("@/api/events", async (orig) => ({ ...(await orig<typeof import("@/api/events")>()), currentClientId: () => "w1" }));
const notify = vi.hoisted(() => vi.fn<(n: { level: string; title: string }) => void>());
vi.mock("@/lib/notify", () => ({ notify, notifyProgress: vi.fn(), dismissNotice: vi.fn() }));

const { ConfirmDialog } = await import("@/components/confirm/ConfirmDialog");
const { AppDialogOutlet } = await import("@/components/dialog/AppDialogOutlet");
const { openNewWorkspaceDialog, presentAskedNewWorkspace } = await import("@/components/workspaces/openNewWorkspace");
const { ProjectsPage } = await import("./ProjectsPage");
const { confirmFirst, daemon, invocationsOf, lastInvocation, needsConfirm, refuse, resetDaemon } = await import("@/test/daemonFakes");

/** workspace.edit's calls that change the given part (its ConfirmIf asks only for --remove-project). */
const edits = (part: string) => invocationsOf("workspace.edit").filter((i) => part in i.args);
const { addThreads, addWorkspace, addWorktrees, menuEntries, panelActive, removeProject, resetPanels, seedWorld, status, texts, thread, updateProject, updateWorkspace, worktree } = await import("@/test/projectsWorld");
const { hoverTooltipText, tooltipText } = await import("@/test/tooltip");
const { useUiStore, workspacePage } = await import("@/stores/ui");
const { resetInstructionsPresses } = await import("@/stores/workspaceActions");
const { useWorkspaceAddProjectStore } = await import("@/stores/workspaceAddProject");
const { useWorkspacesStore } = await import("@/stores/workspaces");
const { useViewsStore } = await import("@/stores/views");
const { useProjectsStore } = await import("@/stores/projects");
const { card } = await import("@/test/cardFakes");
const { editorAppsResource } = await import("@/stores/threadInfo");

/**
 * A workspace's page and the New workspace dialog, against the mock's world
 * (src/test/projectsWorld.ts). The tabs the page opens are read off the fake daemon's layout
 * (panelActive); e2e/workspace-page.spec.ts keeps the hover-only actions (CSS), a File tab
 * drawn, and the files the daemon re-reads after a turn.
 */

const body = (id: string) => document.querySelector<HTMLElement>(`[data-testid="workspace"][data-workspace="${id}"]`) as HTMLElement;
const member = (id: string, projectId: string) => body(id).querySelector<HTMLElement>(`[data-nav-key="m:${id}::${projectId}"]`) as HTMLElement;
const threadRow = (id: string, threadId: string) => body(id).querySelector<HTMLElement>(`[data-nav-key="wt:${id}::${threadId}"]`) as HTMLElement;
const by = (el: HTMLElement, testId: string) => within(el).getByTestId(testId);
const maybe = (el: HTMLElement, testId: string) => within(el).queryByTestId(testId);
const page = () => screen.getByTestId("projects-page");
const list = () => screen.getByTestId("projects-list");
const selection = () => useUiStore.getState().selection;

function renderPage(workspaceId: string) {
  act(() => {
    useUiStore.getState().select(workspacePage(workspaceId));
  });
  return render(
    <>
      <ProjectsPage />
      <ConfirmDialog />
    </>,
  );
}

async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

async function nextFrame() {
  await act(async () => {
    await new Promise((r) => requestAnimationFrame(() => { r(null); }));
  });
}

function openDropdown(trigger: HTMLElement, menuTestId: string): HTMLElement {
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
  return screen.getByTestId(menuTestId);
}

/** A submenu's trigger, focused, then ArrowRight (Radix's keyboard path into it). */
function openSub(trigger: HTMLElement, menuTestId: string): HTMLElement {
  act(() => {
    trigger.focus();
  });
  fireEvent.keyDown(trigger, { key: "ArrowRight" });
  return screen.getByTestId(menuTestId);
}

async function pick(menu: HTMLElement, testId: string) {
  fireEvent.click(within(menu).getByTestId(testId));
  await settle();
}

/** The two workspaces most tests use: shop (synthetic: ghostty-playground first, so it starts threads) and mono (rooted at ~/mono). */
function twoWorkspaces() {
  const shop = addWorkspace("shop", ["repo-gp", "repo-cf"], { primary: "repo-gp" });
  const mono = addWorkspace("mono", ["repo-dot"], { root: "/Users/dev/mono", instructions: "CLAUDE.md", skills: ["release", "demo"] });
  return { shop: shop.id, mono: mono.id };
}

/** A thread in the workspace on its branch with a worktree per git member, as POST /__mock/workspace-thread makes it. */
function workspaceThread(workspaceId: string, id: string, o: { name: string; status?: "busy" | "idle"; primary?: string; branch?: string; archived?: boolean }) {
  const ws = useWorkspacesStore.getState().byId[workspaceId];
  const members = (ws?.members ?? []).map((m) => m.projectId);
  const branch = o.branch ?? `cf/${ws?.name ?? "ws"}`;
  const primary = o.primary ?? ws?.defaultPrimary ?? members[0] ?? "";
  const checkouts = members.map((p) => ({ projectId: p, path: p === "repo-wr" ? "/Users/dev/Documents/writing" : `/wt/${p}/${branch.replace("/", "-")}` }));
  for (const c of checkouts) if (c.projectId !== "repo-wr") addWorktrees(c.projectId, worktree(c.projectId, c.path, branch, { managed: true, status: status({ upstream: "" }) }));
  const cwd = primary === "workspace" ? (ws?.rootPath || ws?.managedDir || "") : (checkouts.find((c) => c.projectId === primary)?.path ?? "");
  const t = thread(id, {
    name: o.name,
    projectId: primary === "workspace" ? "" : primary,
    projectIds: members,
    workspaceId,
    worktreePath: cwd,
    branch,
    createdWorktree: true,
    checkoutPaths: checkouts,
    state: o.status === "busy" ? "connected" : "disconnected",
    status: o.status ?? "idle",
    archivedAtMs: o.archived ? Date.now() : null,
  });
  addThreads(t);
  return t;
}

/** The tab the workspace page opened last (its target's: the current space's unlinked tabs), off the layout. */
const pagePanel = (workspaceId: string) => panelActive(`view:projects:workspace:${workspaceId}`);

beforeEach(async () => {
  resetDaemon();
  seedWorld();
  await resetPanels();
  resetInstructionsPresses();
  card.editors = [{ name: "VS Code", bundleId: "com.microsoft.VSCode", path: "/Applications/Visual Studio Code.app" }];
  editorAppsResource.store.setState({ entries: {} });
  useWorkspaceAddProjectStore.setState({ addingTo: null });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the workspace page's header", () => {
  it("the title block: name, projects and contents; its ⋯ has the row's items (New thread first), Open in Finder (a split item) is file.open-in in Finder", async () => {
    const { mono } = twoWorkspaces();
    renderPage(mono);
    await settle();
    expect(screen.getByTestId("page-name").textContent).toBe("mono");
    const title = screen.getByTestId("workspace-title");
    expect(within(title).getByTestId("workspace-title-name").textContent).toBe("mono");
    expect(within(title).getByTestId("workspace-meta").textContent).toBe("1 project");
    expect(within(title).getByTestId("workspace-title-meta").textContent).toMatch(/^1 project·.+ · .+$/);
    expect(by(body(mono), "workspace-projects-title").textContent).toMatch(/^Projects\(1\)· every thread/);
    let menu = openDropdown(within(title).getByTestId("workspace-page-more"), "workspace-page-more-menu");
    expect(menuEntries(menu)).toEqual(["New thread", "New terminal", "Open in Finder", "Rename", "Add project", "Remove workspace"]);
    await pick(menu, "workspace-menu-reveal");
    expect(lastInvocation("file.open-in")?.args).toEqual({ workspace: mono, app: "com.apple.finder" });
    expect(screen.queryByTestId("workspace-page-more-menu")).toBeNull();
    fireEvent.click(by(body(mono), "workspace-folder-reveal"));
    await settle();
    expect(invocationsOf("file.open-in").map((i) => i.args)).toEqual([{ workspace: mono, app: "com.apple.finder" }, { workspace: mono, app: "com.apple.finder" }]);
    menu = openDropdown(within(title).getByTestId("workspace-page-more"), "workspace-page-more-menu");
    await pick(menu, "workspace-menu-new-thread");
    expect(selection()).toEqual({ kind: "compose", projectId: "repo-dot", workspaceId: mono });
  });

  it("a workspace with no registered member: no New terminal in the page's ⋯", async () => {
    const ws = addWorkspace("sk", ["repo-sk"]);
    removeProject("repo-sk");
    renderPage(ws.id);
    await settle();
    expect(menuEntries(openDropdown(screen.getByTestId("workspace-page-more"), "workspace-page-more-menu"))).toEqual(["New thread", "Open in Finder", "Rename", "Add project", "Remove workspace"]);
    // Its Open in list has no Terminal either (no place for one).
    const split = within(screen.getByTestId("workspace-page-more-menu")).getByTestId("workspace-menu-reveal");
    expect(menuEntries(openSub(split, "workspace-menu-reveal-menu"), true)).toEqual(["Finder", "VS Code"]);
  });

  it("the ⋯'s Open in Finder ›: Finder, the editors (file.open-in on its folder), then Terminal in its folder", async () => {
    const { mono } = twoWorkspaces();
    renderPage(mono);
    await settle();
    const split = () => within(openDropdown(screen.getByTestId("workspace-page-more"), "workspace-page-more-menu")).getByTestId("workspace-menu-reveal");
    let apps = openSub(split(), "workspace-menu-reveal-menu");
    expect(menuEntries(apps, true)).toEqual(["Finder", "VS Code", "—", "Terminal"]);
    fireEvent.click(within(apps).getByTestId("open-in-editor"));
    await settle();
    expect(screen.queryByTestId("workspace-page-more-menu")).toBeNull();
    expect(lastInvocation("file.open-in")?.args).toEqual({ workspace: mono, app: "com.microsoft.VSCode" });
    expect(lastInvocation("file.open-in")?.context).toMatchObject({ activeView: "projects", activeWorkspaceId: mono });
    apps = openSub(split(), "workspace-menu-reveal-menu");
    fireEvent.click(within(apps).getByTestId("open-in-terminal"));
    await settle();
    // The daemon has the folder and gives the shell its owner (terminal.new --workspace).
    expect(lastInvocation("terminal.new")?.args).toEqual({ workspace: mono });
    // A click on its › block opens the apps instead of revealing.
    fireEvent.click(within(split()).getByTestId("workspace-menu-reveal-more"));
    expect(screen.getByTestId("workspace-menu-reveal-menu")).toBeTruthy();
    expect(invocationsOf("file.open-in").filter((i) => i.args.app === "com.apple.finder")).toHaveLength(0);
  });

  it("rename from the header's menu: a taken name is refused, Escape keeps, Enter renames once, leaving the field renames once", async () => {
    const { shop } = twoWorkspaces();
    // The daemon renames it (and the page shows the new name from its event).
    daemon.handlers.set("workspace.rename", (inv) => {
      updateWorkspace(shop, (w) => ({ ...w, name: inv.args.name ?? w.name }));
      return { message: "", resultJson: "" };
    });
    renderPage(shop);
    await settle();
    const input = () => screen.getByTestId<HTMLInputElement>("workspace-name-input");
    await pick(openDropdown(screen.getByTestId("workspace-page-more"), "workspace-page-more-menu"), "workspace-menu-rename");
    expect(document.activeElement).toBe(input());
    fireEvent.change(input(), { target: { value: "MONO" } });
    expect(screen.getByTestId("workspace-name-error").textContent).toBe("A workspace named “MONO” exists.");
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(input()).toBeTruthy();
    fireEvent.keyDown(input(), { key: "Escape" });
    await nextFrame();
    expect(screen.getByTestId("page-name").textContent).toBe("shop");
    expect(invocationsOf("workspace.rename")).toHaveLength(0);

    await pick(openDropdown(screen.getByTestId("workspace-page-more"), "workspace-page-more-menu"), "workspace-menu-rename");
    fireEvent.change(input(), { target: { value: "store" } });
    fireEvent.keyDown(input(), { key: "Enter" });
    await settle();
    await nextFrame();
    expect(screen.getByTestId("page-name").textContent).toBe("store");
    const inv = lastInvocation("workspace.rename");
    expect(inv?.args).toEqual({ name: "store", workspace: shop });
    expect(inv?.context).toMatchObject({ activeView: "projects", activeWorkspaceId: shop });
    // The page's list has the keyboard back, and Enter renamed once (the blur that follows does not again).
    expect(document.activeElement).toBe(list());
    expect(invocationsOf("workspace.rename")).toHaveLength(1);

    // Leaving the field renames, once.
    await pick(openDropdown(screen.getByTestId("workspace-page-more"), "workspace-page-more-menu"), "workspace-menu-rename");
    fireEvent.change(input(), { target: { value: "shop" } });
    fireEvent.blur(input());
    await settle();
    expect(screen.getByTestId("page-name").textContent).toBe("shop");
    expect(invocationsOf("workspace.rename").map((i) => i.args.name)).toEqual(["store", "shop"]);
  });

  it("Remove workspace asks first with the daemon's words; the workspace goes by its name", async () => {
    const { shop, mono } = twoWorkspaces();
    confirmFirst("workspace.remove", ["Remove the workspace “mono”?", "Its root folder ~/dev/mono stays with everything in it. The projects stay."]);
    const r = renderPage(mono);
    await settle();
    await pick(openDropdown(screen.getByTestId("workspace-page-more"), "workspace-page-more-menu"), "workspace-menu-remove");
    const dialog = await screen.findByTestId("confirm-dialog");
    expect(within(dialog).getByRole("heading").textContent).toBe("Remove the workspace “mono”?");
    expect(dialog.textContent).toContain("Its root folder ~/dev/mono stays with everything in it. The projects stay.");
    fireEvent.keyDown(dialog, { key: "Escape" });
    await settle();
    expect(body(mono)).toBeTruthy();
    r.unmount();

    confirmFirst("workspace.remove", ["Remove the workspace “shop”?", "Its instructions and skills are deleted. This cannot be undone. The projects stay."]);
    renderPage(shop);
    await settle();
    await pick(openDropdown(screen.getByTestId("workspace-page-more"), "workspace-page-more-menu"), "workspace-menu-remove");
    expect((await screen.findByTestId("confirm-dialog")).textContent).toContain("Its instructions and skills are deleted. This cannot be undone.");
    fireEvent.click(screen.getByTestId("confirm-ok"));
    await settle();
    const removed = invocationsOf("workspace.remove");
    expect(removed.map((i) => i.confirmed)).toEqual([false, false, true]);
    expect(removed.at(-1)?.args).toEqual({ workspace: "shop" });
  });

  it("the page goes back to the index once its workspace is removed", async () => {
    const { shop } = twoWorkspaces();
    renderPage(shop);
    await settle();
    act(() => {
      useWorkspacesStore.setState((s) => ({ byId: Object.fromEntries(Object.entries(s.byId).filter(([id]) => id !== shop)), order: s.order.filter((id) => id !== shop) }));
    });
    await settle();
    expect(page().getAttribute("data-page")).toBe("index");
    expect(screen.getAllByTestId("index-project")).toHaveLength(5);
  });
});

describe("the workspace's Projects card", () => {
  it("a synthetic workspace: its projects by name with where threads start and their captions, no folder row, no worktrees", async () => {
    const { shop } = twoWorkspaces();
    renderPage(shop);
    await settle();
    const s = body(shop);
    expect(s.hasAttribute("data-rooted")).toBe(false);
    expect(by(s, "workspace-projects-title").textContent).toMatch(/Projects\(2\)\s*· every thread checks these out together on one branch/);
    expect(texts(s, "member-name")).toEqual(["code-foundry", "ghostty-playground"]);
    expect(texts(s, "member-caption")).toEqual(["alexwaumann/code-foundry", "alexwaumann/ghostty-playground"]);
    // The first project given starts threads; its row carries the pill, the others none.
    expect(s.querySelector('[data-testid="workspace-member"][data-default]')?.getAttribute("data-project")).toBe("repo-gp");
    expect(within(s).getAllByTestId("workspace-default")).toHaveLength(1);
    expect(by(member(shop, "repo-gp"), "workspace-default").textContent).toBe("starts here");
    expect(maybe(s, "workspace-folder")).toBeNull();
    expect(maybe(s, "project-worktree")).toBeNull();
  });

  it("a rooted workspace: its folder row (the root, where threads start, marked missing when moved)", async () => {
    const { mono } = twoWorkspaces();
    renderPage(mono);
    await settle();
    const m = body(mono);
    expect(m.getAttribute("data-rooted")).toBe("true");
    const folder = by(m, "workspace-folder");
    expect(folder.getAttribute("data-default")).toBe("true");
    expect(folder.textContent).toContain("Workspace folder");
    expect(by(folder, "workspace-default").textContent).toBe("starts here");
    expect(by(folder, "workspace-root").textContent).toBe("~/mono");
    expect(texts(m, "member-caption")).toEqual(["origin · not GitHub"]);
    expect(maybe(m, "workspace-root-missing")).toBeNull();
    updateWorkspace(mono, (w) => ({ ...w, rootMissing: true }));
    expect(by(m, "workspace-root-missing").textContent).toBe("missing");
    expect(by(m, "workspace-root").getAttribute("data-missing")).toBe("true");
    // Hovering the mark says what to do, in words rather than a CLI verb.
    expect(await hoverTooltipText(by(m, "workspace-root-missing"))).toMatch(/\/mono is missing \(moved or renamed\?\)\. Set the workspace's root to its new place\.$/);
  });

  it("Start here on a project, or on a rooted workspace's folder; the row that starts threads has none", async () => {
    const { shop } = twoWorkspaces();
    const rooted = addWorkspace("rooted", ["repo-cf"], { root: "/Users/dev/rooted", primary: "repo-cf" });
    const r = renderPage(shop);
    await settle();
    expect(maybe(member(shop, "repo-gp"), "member-make-default")).toBeNull();
    const make = by(member(shop, "repo-cf"), "member-make-default");
    expect(make.textContent).toBe("Start here");
    fireEvent.click(make);
    await settle();
    expect(lastInvocation("workspace.edit")?.args).toEqual({ primary: "repo-cf", workspace: shop });
    // Once the daemon says so, the pill moves and Start here goes.
    updateWorkspace(shop, (w) => ({ ...w, defaultPrimary: "repo-cf" }));
    expect(body(shop).querySelector('[data-testid="workspace-member"][data-default]')?.getAttribute("data-project")).toBe("repo-cf");
    expect(maybe(member(shop, "repo-cf"), "member-make-default")).toBeNull();
    r.unmount();

    renderPage(rooted.id);
    await settle();
    const folder = by(body(rooted.id), "workspace-folder");
    expect(folder.hasAttribute("data-default")).toBe(false);
    fireEvent.click(by(folder, "member-make-default"));
    await settle();
    expect(lastInvocation("workspace.edit")?.args).toEqual({ primary: "workspace", workspace: rooted.id });
    updateWorkspace(rooted.id, (w) => ({ ...w, defaultPrimary: "workspace" }));
    expect(by(body(rooted.id), "workspace-folder").getAttribute("data-default")).toBe("true");
    expect(body(rooted.id).querySelector('[data-testid="workspace-member"][data-default]')).toBeNull();
  });

  it("Add project lists the registered projects not in it; Remove takes one out at once, with a toast and Undo", async () => {
    const { shop } = twoWorkspaces();
    daemon.handlers.set("workspace.edit", (inv) => {
      if (inv.args["remove-project"] && !inv.confirmed) throw needsConfirm({ command: "workspace.edit", message: "Remove ghostty-playground from workspace shop? Nothing on disk is deleted, and its threads keep their checkouts." });
      return { message: "", resultJson: "" };
    });
    renderPage(shop);
    await settle();
    fireEvent.click(by(body(shop), "workspace-add-member"));
    await settle();
    const options = () => within(screen.getByRole("dialog")).getAllByRole("option");
    // Plain folders can be members too.
    expect(options().map((o) => o.textContent)).toEqual(["dotfiles", "sketches", "writing"]);
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("option", { name: "writing" }));
    await settle();
    expect(lastInvocation("workspace.edit")?.args).toEqual({ "add-project": "repo-wr", workspace: shop });
    updateWorkspace(shop, (w) => ({ ...w, members: [...w.members, { projectId: "repo-wr", worktreePath: "" }] }));
    expect(texts(body(shop), "member-name")).toEqual(["code-foundry", "ghostty-playground", "writing"]);
    expect(screen.getByTestId("workspace-meta").textContent).toBe("3 projects");

    // The user's Remove is their yes: the daemon's question (for threads and pages) is not shown.
    const remove = by(member(shop, "repo-gp"), "member-remove");
    expect(remove.textContent).toBe("Remove");
    notify.mockClear();
    fireEvent.click(remove);
    await settle();
    expect(screen.queryByTestId("confirm-dialog")).toBeNull();
    expect(edits("remove-project").map((i) => i.confirmed)).toEqual([true]);
    expect(lastInvocation("workspace.edit")?.args).toEqual({ "remove-project": "repo-gp", workspace: shop });
    const toast = notify.mock.calls.at(-1)?.[0] as { title: string; action?: { label: string; onClick: () => void } } | undefined;
    expect(toast?.title).toBe("ghostty-playground is out of “shop”");
    expect(toast?.action?.label).toBe("Undo");
    toast?.action?.onClick();
    await settle();
    // It was where new threads start, and is that again.
    expect(lastInvocation("workspace.edit")?.args).toEqual({ "add-project": "repo-gp", primary: "repo-gp", workspace: shop });
    // Once the folder starts threads (the mock's fallback; the daemon picks the first member left), a synthetic workspace's folder row shows.
    updateWorkspace(shop, (w) => ({ ...w, members: w.members.filter((m) => m.projectId !== "repo-gp"), defaultPrimary: "workspace" }));
    expect(texts(body(shop), "member-name")).toEqual(["code-foundry", "writing"]);
    expect(by(body(shop), "workspace-folder").getAttribute("data-default")).toBe("true");
    expect(by(body(shop), "workspace-folder").textContent).toContain("kept by the app");

    // A member that threads did not start in comes back as it was, and where they start stays.
    notify.mockClear();
    fireEvent.click(by(member(shop, "repo-wr"), "member-remove"));
    await settle();
    (notify.mock.calls.at(-1)?.[0] as { action?: { onClick: () => void } } | undefined)?.action?.onClick();
    await settle();
    expect(lastInvocation("workspace.edit")?.args).toEqual({ "add-project": "repo-wr", workspace: shop });
  });

  it("the index row's Add project opens the list here", async () => {
    const { shop } = twoWorkspaces();
    renderPage(shop);
    act(() => {
      useWorkspaceAddProjectStore.setState({ addingTo: shop });
    });
    await settle();
    expect(screen.getByRole("dialog").textContent).toContain("Add a project");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("option", { name: "dotfiles" }));
    await settle();
    expect(lastInvocation("workspace.edit")?.args).toEqual({ "add-project": "repo-dot", workspace: shop });
  });

  it("a project named “workspace”: Start here and Remove go by its id, not the workspace's folder", async () => {
    updateProject("repo-dot", (p) => ({ ...p, name: "workspace" }));
    const { mono } = twoWorkspaces();
    renderPage(mono);
    await settle();
    expect(by(body(mono), "workspace-folder").getAttribute("data-default")).toBe("true");
    const dot = member(mono, "repo-dot");
    expect(by(dot, "member-name").textContent).toBe("workspace");
    fireEvent.click(by(dot, "member-make-default"));
    await settle();
    expect(lastInvocation("workspace.edit")?.args).toEqual({ primary: "repo-dot", workspace: mono });
    updateWorkspace(mono, (w) => ({ ...w, defaultPrimary: "repo-dot" }));
    expect(body(mono).querySelector('[data-testid="workspace-member"][data-default]')?.getAttribute("data-project")).toBe("repo-dot");
    expect(by(body(mono), "workspace-folder").hasAttribute("data-default")).toBe(false);
    fireEvent.click(by(member(mono, "repo-dot"), "member-remove"));
    await settle();
    expect(lastInvocation("workspace.edit")?.args).toEqual({ "remove-project": "repo-dot", workspace: mono });
    updateWorkspace(mono, (w) => ({ ...w, members: [], defaultPrimary: "workspace" }));
    expect(within(body(mono)).queryAllByTestId("workspace-member")).toHaveLength(0);
  });

  it("an unregistered member reads “not registered”; no member row opens anything (the rows tint on hover only)", async () => {
    const ws = addWorkspace("sk", ["repo-sk", "repo-cf"]);
    removeProject("repo-sk");
    renderPage(ws.id);
    await settle();
    const sk = member(ws.id, "repo-sk");
    expect(by(sk, "workspace-member").getAttribute("data-unregistered")).toBe("true");
    expect(sk.textContent).toContain("not registered");
    // A click moves the cursor; a double click or Enter opens nothing, on a registered one too.
    fireEvent.click(sk);
    fireEvent.doubleClick(sk);
    expect(sk.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(list(), { key: "Enter" });
    expect(pagePanel(ws.id)).toBeNull();
    const cf = member(ws.id, "repo-cf");
    fireEvent.doubleClick(cf);
    expect(cf.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(list(), { key: "Enter" });
    expect(pagePanel(ws.id)).toBeNull();
    expect(selection()).toEqual(workspacePage(ws.id));
  });
});

describe("the workspace's Threads table", () => {
  it("Branch | Thread | Runs in | Changes over every member, working first, archived only counted; the row menu shows changes only where there are some; a click opens the thread", async () => {
    const ws = addWorkspace("platform", ["repo-cf", "repo-gp", "repo-wr"], { primary: "repo-cf" });
    const idle = workspaceThread(ws.id, "s-helper", { name: "helper", branch: "cf/helper" });
    const driver = workspaceThread(ws.id, "s-driver", { name: "driver", status: "busy" });
    workspaceThread(ws.id, "s-old", { name: "old", archived: true });
    // ghostty-playground's worktree has two files changed.
    const gpPath = "/wt/repo-gp/cf-platform";
    updateProject("repo-gp", (p) => ({ ...p, worktrees: p.worktrees.map((w) => (w.path === gpPath ? { ...w, status: status({ upstream: "", modified: 2, dirty: true }) } : w)) }));
    renderPage(ws.id);
    await settle();
    const b = body(ws.id);
    expect(by(b, "workspace-threads-title").textContent).toMatch(/Threads\s*· 1 working · 1 idle · 1 archived/);
    expect(by(b, "threads-head").textContent).toBe("BranchThreadRuns inChanges");
    expect(within(b).getAllByTestId("workspace-thread")).toHaveLength(2);
    // The name alone: the status is the dot (live while it works), no word.
    expect(texts(b, "thread-name")).toEqual(["driver", "helper"]);
    const d = threadRow(ws.id, driver.id);
    expect(by(d, "thread-branch").textContent).toBe("cf/platform");
    // Runs in: its primary project's checkout, by the project's name.
    expect(by(d, "thread-runs-in").textContent).toBe("code-foundry");
    expect(by(d, "thread-runs-in").getAttribute("data-kind")).toBe("checkout");
    expect(d.querySelectorAll('[data-live="true"]')).toHaveLength(1);
    expect(by(d, "thread-changes").textContent).toBe("2 files");
    expect(by(threadRow(ws.id, idle.id), "thread-changes").textContent).toBe("clean");
    expect(by(threadRow(ws.id, idle.id), "thread-changes").getAttribute("data-clean")).toBe("true");

    // Commits on code-foundry's checkout add up with ghostty-playground's files.
    const cfPath = "/wt/repo-cf/cf-platform";
    updateProject("repo-cf", (p) => ({ ...p, worktrees: p.worktrees.map((w) => (w.path === cfPath ? { ...w, status: status({ upstream: "", baseRef: "origin/main", baseAhead: 2 }) } : w)) }));
    expect(by(d, "thread-changes").textContent).toBe("2 files · 2 commits");

    // The row menu: Show changes only for the members with some, then Finder and the path.
    let menu = openDropdown(by(d, "thread-more"), "thread-more-menu");
    expect(menuEntries(menu)).toEqual(["Show changes in code-foundry", "Show changes in ghostty-playground", "Open in Finder", "Copy path"]);
    fireEvent.keyDown(menu, { key: "Escape" });
    await settle();
    updateProject("repo-cf", (p) => ({ ...p, worktrees: p.worktrees.map((w) => (w.path === cfPath ? { ...w, status: status({ upstream: "" }) } : w)) }));
    menu = openDropdown(by(d, "thread-more"), "thread-more-menu");
    expect(menuEntries(menu)).toEqual(["Show changes in ghostty-playground", "Open in Finder", "Copy path"]);
    fireEvent.click(within(menu).getByText("Show changes in ghostty-playground"));
    await settle();
    expect(pagePanel(ws.id)).toMatchObject({ open: true, kind: "diff", params: { project: "repo-gp", worktree: gpPath } });
    expect(page().getAttribute("data-page")).toBe("workspace");
    menu = openDropdown(by(d, "thread-more"), "thread-more-menu");
    await pick(menu, "thread-menu-reveal");
    const reveal = lastInvocation("file.open-in");
    expect(reveal?.args).toEqual({ base: driver.worktreePath, app: "com.apple.finder" });
    expect(reveal?.context).toMatchObject({ activeProjectId: "repo-cf", activeWorktreePath: driver.worktreePath });
    // Open in Finder is a split item: its › lists Finder, the editors and Terminal, all on the checkout Runs in names.
    const split = () => within(openDropdown(by(d, "thread-more"), "thread-more-menu")).getByTestId("thread-menu-reveal");
    let apps = openSub(split(), "thread-menu-reveal-menu");
    expect(menuEntries(apps, true)).toEqual(["Finder", "VS Code", "—", "Terminal"]);
    fireEvent.click(within(apps).getByTestId("open-in-editor"));
    await settle();
    expect(lastInvocation("file.open-in")?.args).toEqual({ base: driver.worktreePath, app: "com.microsoft.VSCode" });
    apps = openSub(split(), "thread-menu-reveal-menu");
    fireEvent.click(within(apps).getByTestId("open-in-terminal"));
    await settle();
    expect(lastInvocation("terminal.new")?.context).toMatchObject({ activeProjectId: "repo-cf", activeWorktreePath: driver.worktreePath });

    // Its chevron opens the thread; so does a click on the row.
    expect(tooltipText(by(d, "thread-open"))).toBe("Open thread");
    fireEvent.click(by(d, "thread-open"));
    expect(selection()).toEqual({ kind: "thread", id: driver.id });
    act(() => {
      useUiStore.getState().select(workspacePage(ws.id));
    });
    await settle();
    fireEvent.click(threadRow(ws.id, idle.id));
    expect(selection()).toEqual({ kind: "thread", id: idle.id });
  });

  it("a thread whose primary is the workspace's folder: Open in Finder shows the folder", async () => {
    const { mono } = twoWorkspaces();
    const t = workspaceThread(mono, "s-docs", { name: "docs", primary: "workspace" });
    renderPage(mono);
    await settle();
    const r = threadRow(mono, t.id);
    expect(by(r, "thread-changes").textContent).toBe("clean");
    expect(by(r, "thread-runs-in").textContent).toBe("workspace folder");
    expect(by(r, "thread-runs-in").getAttribute("data-kind")).toBe("folder");
    // Nothing changed: no Show changes.
    const menu = openDropdown(by(r, "thread-more"), "thread-more-menu");
    expect(menuEntries(menu)).toEqual(["Open in Finder", "Copy path"]);
    await pick(menu, "thread-menu-reveal");
    expect(lastInvocation("file.open-in")?.args).toEqual({ workspace: mono, app: "com.apple.finder" });
    // Its › opens the workspace's folder: file.open-in, and Terminal there.
    const split = within(openDropdown(by(r, "thread-more"), "thread-more-menu")).getByTestId("thread-menu-reveal");
    const apps = openSub(split, "thread-menu-reveal-menu");
    expect(menuEntries(apps, true)).toEqual(["Finder", "VS Code", "—", "Terminal"]);
    fireEvent.click(within(apps).getByTestId("open-in-editor"));
    await settle();
    expect(lastInvocation("file.open-in")?.args).toEqual({ workspace: mono, app: "com.microsoft.VSCode" });
  });

  it("a narrow Threads table drops Runs in (its row menu's Open in still goes there)", async () => {
    const { mono } = twoWorkspaces();
    workspaceThread(mono, "s-docs", { name: "docs", primary: "workspace" });
    const spy = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
    try {
      renderPage(mono);
      await settle();
      const b = body(mono);
      expect(by(b, "threads-head").textContent).toBe("BranchThreadChanges");
      expect(within(b).queryAllByTestId("thread-runs-in")).toHaveLength(0);
    } finally {
      spy.mockRestore();
    }
  });

  it("members show by name, not by id, and the keyboard walks them then the threads", async () => {
    // repo-cf sorts first by id; as "Zebra" it goes last by name.
    updateProject("repo-cf", (p) => ({ ...p, name: "Zebra" }));
    const ws = addWorkspace("zoo", ["repo-cf", "repo-gp", "repo-dot"], { primary: "repo-gp" });
    const t = workspaceThread(ws.id, "s-zt", { name: "zt" });
    renderPage(ws.id);
    await settle();
    expect(texts(body(ws.id), "member-name")).toEqual(["dotfiles", "ghostty-playground", "Zebra"]);
    expect(document.activeElement).toBe(list());
    const cursor = () => document.querySelector('[aria-selected="true"][data-nav-key]')?.getAttribute("data-nav-key");
    fireEvent.keyDown(list(), { key: "ArrowDown" });
    expect(cursor()).toBe(`m:${ws.id}::repo-dot`);
    for (let i = 0; i < 3; i++) fireEvent.keyDown(list(), { key: "ArrowDown" });
    expect(cursor()).toBe(`wt:${ws.id}::${t.id}`);
    fireEvent.keyDown(list(), { key: "Enter" });
    expect(selection()).toEqual({ kind: "thread", id: t.id });
  });
});

describe("the workspace's Instructions and skills", () => {
  it("a synthetic workspace without either: the rows say so and where they live; what a thread writes shows up", async () => {
    const { shop } = twoWorkspaces();
    renderPage(shop);
    await settle();
    const s = body(shop);
    expect(by(s, "workspace-threads-title").textContent).toMatch(/Threads\s*· none yet/);
    expect(by(s, "workspace-threads-empty")).toBeTruthy();
    expect(by(s, "workspace-instructions-label").textContent).toBe("CLAUDE.md");
    expect(by(s, "workspace-instructions-none").textContent).toBe("None yet");
    expect(by(s, "workspace-edit-instructions").textContent).toBe("Write instructions");
    // Whom it reaches is its tooltip, not text on the row.
    expect(tooltipText(by(s, "workspace-edit-instructions"))).toBe("Starts a thread");
    expect(by(s, "workspace-instructions").textContent).not.toMatch(/starts a thread/i);
    expect(maybe(s, "workspace-instructions-open")).toBeNull();
    expect(by(s, "workspace-skills-none").textContent).toBe("None yet");
    expect(by(s, "workspace-folder-path").textContent).toMatch(new RegExp(`/workspaces/${shop} · kept by the app$`));

    // What a thread writes in the workspace's folder shows up (the daemon re-reads it after a turn).
    updateWorkspace(shop, (w) => ({ ...w, instructions: `${w.managedDir ?? ""}/AGENTS.md`, skills: ["docs", "lint"] }));
    expect(by(s, "workspace-instructions-label").textContent).toBe("AGENTS.md");
    expect(by(s, "workspace-instructions-path").textContent).toMatch(/\/AGENTS\.md$/);
    expect(by(s, "workspace-instructions-open").textContent).toBe("View");
    expect(by(s, "workspace-edit-instructions").textContent).toBe("Edit instructions");
    expect(by(s, "workspace-skills-list").textContent).toBe("docs, lint");

    // Browse marketplace: Settings → Skills.
    fireEvent.click(by(s, "workspace-browse-skills"));
    expect(useViewsStore.getState()).toMatchObject({ settingsOpen: true, settingsPage: "skills" });
  });

  it("a rooted workspace: the root's instructions and skills", async () => {
    const { mono } = twoWorkspaces();
    renderPage(mono);
    await settle();
    const m = body(mono);
    expect(by(m, "workspace-instructions").getAttribute("data-file")).toBe("/Users/dev/mono/CLAUDE.md");
    expect(by(m, "workspace-instructions-path").textContent).toBe("~/mono/CLAUDE.md");
    expect(by(m, "workspace-skills-list").textContent).toBe("demo, release");
    expect(by(m, "workspace-folder-path").textContent).toBe("~/mono · its root");

    // The folder row: Copy path, and Open in Finder with its Open in list for the root.
    expect(by(m, "workspace-folder-copy-path").getAttribute("aria-label")).toBe("Copy path");
    fireEvent.click(by(m, "workspace-folder-reveal"));
    await settle();
    expect(lastInvocation("file.open-in")?.args).toEqual({ workspace: mono, app: "com.apple.finder" });
    const apps = openDropdown(by(m, "workspace-folder-open-in-more"), "workspace-folder-open-in-menu");
    expect(menuEntries(apps, true)).toEqual(["Finder", "VS Code", "—", "Terminal"]);
    await pick(apps, "workspace-folder-open-editor");
    expect(lastInvocation("file.open-in")?.args).toEqual({ workspace: mono, app: "com.microsoft.VSCode" });

    // View: the root's instructions as a File tab, for the workspace page.
    fireEvent.click(by(m, "workspace-instructions-open"));
    await settle();
    expect(pagePanel(mono)).toMatchObject({ open: true, title: "CLAUDE.md" });
    expect(pagePanel(mono)?.params.path).toBe("/Users/dev/mono/CLAUDE.md");
  });

  it("Write instructions starts a thread in the workspace's folder; while it is on its first turn a press only shows it; idle, a press steers it", async () => {
    const { mono } = twoWorkspaces();
    updateWorkspace(mono, (w) => ({ ...w, instructions: "" }));
    daemon.handlers.set("thread.new", () => ({ message: "", resultJson: JSON.stringify({ thread: { id: "s-new" }, reused: false }) }));
    renderPage(mono);
    await settle();
    const m = body(mono);
    expect(by(m, "workspace-edit-instructions").getAttribute("data-reach")).toBe("Starts a thread");
    fireEvent.click(by(m, "workspace-edit-instructions"));
    await settle();
    const started = lastInvocation("thread.new");
    expect(started?.args).toMatchObject({ workspace: mono, project: "workspace", "new-worktree": "false" });
    expect(started?.context).toMatchObject({ activeView: "compose", activeWorkspaceId: mono });
    expect(started?.args.prompt).toContain("/Users/dev/mono/CLAUDE.md");

    // Again while that thread is still on its first turn: it is only shown, nothing is sent or started.
    addThreads(thread("s-new", { name: "s-new", projectId: "", projectIds: ["repo-dot"], workspaceId: mono, worktreePath: "/Users/dev/mono", state: "starting", status: "busy" }));
    expect(by(m, "workspace-edit-instructions").getAttribute("data-reach")).toMatch(/^Sends to /);
    fireEvent.click(by(m, "workspace-edit-instructions"));
    await settle();
    expect(selection()).toEqual({ kind: "thread", id: "s-new" });
    expect(invocationsOf("thread.send")).toHaveLength(0);
    expect(invocationsOf("thread.new")).toHaveLength(1);

    // Once it is up and idle: the thread in the workspace's folder is steered, not a second one started.
    addThreads(thread("s-new", { name: "s-new", projectId: "", projectIds: ["repo-dot"], workspaceId: mono, worktreePath: "/Users/dev/mono", state: "connected", status: "idle" }));
    act(() => {
      useUiStore.getState().select(workspacePage(mono));
    });
    await settle();
    fireEvent.click(by(body(mono), "workspace-edit-instructions"));
    await settle();
    expect(lastInvocation("thread.send")?.args.text).toContain("/Users/dev/mono/CLAUDE.md");
    expect(lastInvocation("thread.send")?.context).toMatchObject({ activeThreadId: "s-new", activeWorkspaceId: mono });
    expect(invocationsOf("thread.new")).toHaveLength(1);
    expect(selection()).toEqual({ kind: "thread", id: "s-new" });
  });

  it("Edit instructions steers once and shows the thread (no toast); while it works a press only shows it", async () => {
    const { mono } = twoWorkspaces();
    daemon.handlers.set("thread.send", () => ({ message: "Sent. wait with: code-foundry thread wait s-driver", resultJson: "" }));
    addThreads(thread("s-driver", { name: "driver", projectId: "", projectIds: ["repo-dot"], workspaceId: mono, worktreePath: "/Users/dev/mono", state: "connected", status: "busy" }));
    renderPage(mono);
    await settle();
    expect(tooltipText(by(body(mono), "workspace-edit-instructions"))).toBe("Sends to driver");
    fireEvent.click(by(body(mono), "workspace-edit-instructions"));
    await settle();
    expect(selection()).toEqual({ kind: "thread", id: "s-driver" });
    // The selected thread shows the prompt: no success toast.
    expect(notify).not.toHaveBeenCalled();
    expect(invocationsOf("thread.send")).toHaveLength(1);

    // Still working on it: shown again, not sent again.
    act(() => {
      useUiStore.getState().select(workspacePage(mono));
    });
    await settle();
    fireEvent.click(by(body(mono), "workspace-edit-instructions"));
    await settle();
    expect(selection()).toEqual({ kind: "thread", id: "s-driver" });
    expect(invocationsOf("thread.send")).toHaveLength(1);

    // Done: the next press steers again.
    addThreads(thread("s-driver", { name: "driver", projectId: "", projectIds: ["repo-dot"], workspaceId: mono, worktreePath: "/Users/dev/mono", state: "connected", status: "idle" }));
    act(() => {
      useUiStore.getState().select(workspacePage(mono));
    });
    await settle();
    fireEvent.click(by(body(mono), "workspace-edit-instructions"));
    await settle();
    expect(invocationsOf("thread.send")).toHaveLength(2);
    expect(invocationsOf("thread.new")).toHaveLength(0);
  });
});

describe("the New workspace dialog", () => {
  function openDialog() {
    render(<AppDialogOutlet />);
    act(() => {
      openNewWorkspaceDialog();
    });
  }
  const dialog = () => screen.getByTestId("new-workspace-dialog");
  const nameInput = () => within(dialog()).getByTestId<HTMLInputElement>("new-workspace-name");
  const submit = () => within(dialog()).getByTestId<HTMLButtonElement>("new-workspace-submit");
  const check = (projectId: string) => {
    fireEvent.click(within(dialog().querySelector(`[data-project="${projectId}"]`) as HTMLElement).getByRole("checkbox"));
  };

  it("a name and its projects, then workspace.new with them in the page's order; it closes and the workspace's row opens its page", async () => {
    // The daemon makes it, the first project given starting its threads.
    daemon.handlers.set("workspace.new", (inv) => {
      const names = (inv.args.projects ?? "").split(",");
      const ids = names.map((n) => Object.values(useProjectsStore.getState().byId).find((p) => p.name === n)?.id ?? n);
      addWorkspace(inv.args.name ?? "", ids, { primary: ids[0] });
      return { message: "", resultJson: "" };
    });
    render(<><ProjectsPage /><AppDialogOutlet /></>);
    expect(screen.getByTestId("workspaces-empty")).toBeTruthy();
    fireEvent.click(screen.getByTestId("projects-new-workspace"));
    await settle();
    await settle();
    expect(document.activeElement).toBe(nameInput());
    expect(submit().disabled).toBe(true);
    fireEvent.change(nameInput(), { target: { value: "workspace" } });
    expect(within(dialog()).getByTestId("new-workspace-name-error").textContent).toBe("“workspace” is reserved.");
    fireEvent.change(nameInput(), { target: { value: "payments" } });
    expect(submit().disabled).toBe(true); // no project yet
    check("repo-gp");
    check("repo-dot");
    expect(submit().disabled).toBe(false);
    fireEvent.click(submit());
    await settle();
    expect(screen.queryByTestId("new-workspace-dialog")).toBeNull();
    // The page's order (by name): dotfiles first, so it is the default primary.
    expect(lastInvocation("workspace.new")?.args).toEqual({ name: "payments", projects: "dotfiles,ghostty-playground" });
    const created = screen.getByTestId("index-workspace");
    expect(by(created, "workspace-name").textContent).toBe("payments");
    fireEvent.click(created);
    expect(screen.getByTestId("page-name").textContent).toBe("payments");
    const c = screen.getByTestId("workspace");
    expect(texts(c, "member-name")).toEqual(["dotfiles", "ghostty-playground"]);
    expect(c.querySelector('[data-testid="workspace-member"][data-default]')?.getAttribute("data-project")).toBe("repo-dot");
  });

  it("a taken name, whatever its case, is caught before the daemon is asked; a refusal shows the daemon's words", async () => {
    addWorkspace("payments", ["repo-cf"]);
    daemon.handlers.set("workspace.new", () => {
      throw refuse("a workspace named books exists in the config");
    });
    openDialog();
    await settle();
    fireEvent.change(nameInput(), { target: { value: "Payments" } });
    expect(within(dialog()).getByTestId("new-workspace-name-error").textContent).toBe("A workspace named “Payments” exists.");
    fireEvent.change(nameInput(), { target: { value: "books" } });
    check("repo-cf");
    fireEvent.click(submit());
    await settle();
    expect(within(dialog()).getByTestId("new-workspace-error").textContent).toBe("a workspace named books exists in the config");
  });

  it("a dialog a caller asked for saves and closes as any, also once the daemon no longer knows its wait", async () => {
    // The daemon runs it as an ordinary run when its wait is gone (a restart, a reconnect): the
    // dialog then closes as after any save, and nothing more is said about it.
    daemon.handlers.set("workspace.new", (inv) => {
      addWorkspace(inv.args.name ?? "", ["repo-cf"]);
      return { message: "", resultJson: "" };
    });
    render(<AppDialogOutlet />);
    act(() => {
      presentAskedNewWorkspace({ id: "d-1", window: "w1", name: "payments", projects: "repo-cf" });
    });
    await settle();
    expect(nameInput().value).toBe("payments");
    fireEvent.click(submit());
    await settle();
    expect(screen.queryByTestId("new-workspace-dialog")).toBeNull();
    expect(lastInvocation("workspace.new")?.args).toMatchObject({ name: "payments", dialog: "d-1", window: "w1" });
    expect(invocationsOf("dialog.answered")).toHaveLength(0);
  });

  describe("closed by the user while a caller's workspace.new runs", () => {
    /** The caller's ask opened, Create pressed with workspace.new held, then Escape; `end` lets the run end. */
    async function closeWhileItRuns(end: () => unknown) {
      notify.mockClear();
      let release!: () => void;
      const released = new Promise<void>((r) => {
        release = r;
      });
      daemon.handlers.set("workspace.new", async () => {
        await released;
        return end() as never;
      });
      render(<AppDialogOutlet />);
      act(() => {
        presentAskedNewWorkspace({ id: "d-1", window: "w1", name: "payments", projects: "repo-cf" });
      });
      await settle();
      fireEvent.click(submit());
      await settle();
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
      await settle();
      expect(screen.queryByTestId("new-workspace-dialog")).toBeNull();
      // Its run answers the caller, not the close.
      expect(invocationsOf("dialog.answered")).toHaveLength(0);
      release();
      await settle();
    }

    it("created: the daemon's run was the caller's answer, and nothing more is said", async () => {
      await closeWhileItRuns(() => {
        addWorkspace("payments", ["repo-cf"]);
        return { message: "", resultJson: "" };
      });
      expect(invocationsOf("dialog.answered")).toHaveLength(0);
      expect(notify).not.toHaveBeenCalled();
    });

    it("refused: the caller hears the refusal, and a toast says it", async () => {
      await closeWhileItRuns(() => {
        throw refuse("a workspace named payments exists in the config");
      });
      expect(invocationsOf("dialog.answered").map((i) => i.args)).toEqual([
        { dialog: "d-1", window: "w1", answer: "refused", value: "a workspace named payments exists in the config" },
      ]);
      expect(notify).toHaveBeenCalledWith({ level: "error", title: "Could not create the workspace", description: "a workspace named payments exists in the config" });
    });
  });

  it("a caller's workspace.new refused while it shows, then closed: the caller hears the refusal that it showed", async () => {
    daemon.handlers.set("workspace.new", () => {
      throw refuse("a workspace named payments exists in the config");
    });
    render(<AppDialogOutlet />);
    act(() => {
      presentAskedNewWorkspace({ id: "d-1", window: "w1", name: "payments", projects: "repo-cf" });
    });
    await settle();
    fireEvent.click(submit());
    await settle();
    expect(within(dialog()).getByTestId("new-workspace-error").textContent).toBe("a workspace named payments exists in the config");
    expect(invocationsOf("dialog.answered")).toHaveLength(0);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await settle();
    expect(invocationsOf("dialog.answered").map((i) => i.args)).toEqual([
      { dialog: "d-1", window: "w1", answer: "refused", value: "a workspace named payments exists in the config" },
    ]);
  });

  it("a caller's workspace.new refused while it shows, then the name edited: the refusal goes, and a close is the user's no", async () => {
    daemon.handlers.set("workspace.new", () => {
      throw refuse("a workspace named payments exists in the config");
    });
    render(<AppDialogOutlet />);
    act(() => {
      presentAskedNewWorkspace({ id: "d-1", window: "w1", name: "payments", projects: "repo-cf" });
    });
    await settle();
    fireEvent.click(submit());
    await settle();
    expect(within(dialog()).getByTestId("new-workspace-error").textContent).toBe("a workspace named payments exists in the config");
    fireEvent.change(nameInput(), { target: { value: "payments-2" } });
    expect(within(dialog()).queryByTestId("new-workspace-error")).toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await settle();
    expect(invocationsOf("dialog.answered").map((i) => i.args)).toEqual([{ dialog: "d-1", window: "w1", answer: "declined" }]);
  });

  it("lists the projects by name", async () => {
    updateProject("repo-cf", (p) => ({ ...p, name: "Zebra" }));
    openDialog();
    await settle();
    expect([...dialog().querySelectorAll('[data-testid="new-workspace-project"] label')].map((l) => l.textContent)).toEqual(["dotfiles", "ghostty-playground", "sketches", "writing", "Zebra"]);
  });
});
