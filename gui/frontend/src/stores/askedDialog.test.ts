import { beforeEach, expect, it, vi } from "vitest";

vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
vi.mock("./projectsPage", () => ({ showWorkspacePage: vi.fn(), showProjectOnProjectsPage: vi.fn(() => true) }));
const notify = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notify", () => ({ notify, notifyProgress: vi.fn(), dismissNotice: vi.fn() }));

const { daemon, invocationsOf, refuse, resetDaemon } = await import("@/test/daemonFakes");
const { finishAddProject, openAddProject, selectAddedProject, useAddProjectStore } = await import("./addProject");
const { showProjectOnProjectsPage } = await import("./projectsPage");
const { useProjectsStore } = await import("./projects");

beforeEach(() => {
  resetDaemon();
  notify.mockClear();
  useAddProjectStore.setState({ open: false, tab: "local", seq: 0, created: null, busy: null, stay: false, asked: null });
});

// The daemon refuses an answer whose wait it no longer knows (it restarted, or pruned the window's
// dialogs on a reconnect). What the dialog added is added all the same, so the user hears nothing
// of that refusal, and the dialog closes onto the project as after any add.
it("a refused answer to an Add Project ask is silent, and the project is shown", async () => {
  daemon.handlers.set("dialog.answered", () => {
    throw refuse("no dialog of the app waits for that answer: its caller stopped waiting");
  });
  useProjectsStore.setState((s) => ({ byId: { ...s.byId, web: { id: "web", name: "web", path: "/Users/me/web" } as never } }));
  openAddProject("local", { asked: { id: "d1", window: "w1" } });
  await Promise.resolve();
  finishAddProject({ project: "web" });
  selectAddedProject("web");
  await vi.waitFor(() => {
    expect(invocationsOf("dialog.answered")).toHaveLength(1);
  });
  // The refusal is handled in microtasks after the call: a task boundary has run them all.
  await new Promise((r) => setTimeout(r, 0));
  expect(notify).not.toHaveBeenCalled();
  expect(useAddProjectStore.getState()).toMatchObject({ open: false, asked: null });
  expect(showProjectOnProjectsPage).toHaveBeenCalledWith("web");
});
