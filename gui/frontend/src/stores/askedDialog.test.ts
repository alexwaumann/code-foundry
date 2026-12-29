import { beforeEach, expect, it, vi } from "vitest";

vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
vi.mock("@/api/events", async (orig) => ({ ...(await orig<typeof import("@/api/events")>()), currentClientId: () => "w1" }));
vi.mock("./projectsPage", () => ({ showWorkspacePage: vi.fn(), showProjectOnProjectsPage: vi.fn(() => true) }));
const notify = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notify", () => ({ notify, notifyProgress: vi.fn(), dismissNotice: vi.fn() }));

const { daemon, invocationsOf, refuse, resetDaemon } = await import("@/test/daemonFakes");
const { finishAddProject, openAddProject, selectAddedProject, useAddProjectStore } = await import("./addProject");
const { showProjectOnProjectsPage } = await import("./projectsPage");
const { useProjectsStore } = await import("./projects");
const { openAsked } = await import("./askedDialog");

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

// An ask for a dialog that the window shows already leaves it as it is, with whatever the user put
// in it, and tells the caller that it is busy; a thread's ask (ack) is told at once that it
// opened, and nothing waits for it there. A dialog that cannot open says why, which is no decline
// of the user's: declined with a value.
it.each([
  ["a caller that waits", {}, false, null, [], { id: "d1", window: "w1" }],
  ["the dialog open already", {}, true, null, ["busy"], undefined],
  ["a thread's ask", { ack: "true" }, false, null, ["shown"], null],
  ["a thread's ask, the dialog open already", { ack: "true" }, true, null, ["busy"], undefined],
  ["a caller that waits, the dialog cannot open", {}, false, "no such space", ["declined:no such space"], { id: "d1", window: "w1" }],
  ["a thread's ask, the dialog cannot open", { ack: "true" }, false, "no such space", ["declined:no such space"], null],
] as const)("%s", (_what, extra, open, why, answers, opened) => {
  const open_ = vi.fn(() => why);
  openAsked({ id: "d1", window: "w1", ...extra }, () => open, open_);
  expect(invocationsOf("dialog.answered").map((i) => [i.args.answer, i.args.value].filter(Boolean).join(":"))).toEqual(answers);
  if (opened === undefined) expect(open_).not.toHaveBeenCalled();
  else expect(open_).toHaveBeenCalledWith(opened);
});

it("another window's ask is not this window's", () => {
  const open = vi.fn(() => null);
  openAsked({ id: "d1", window: "w2" }, () => false, open);
  expect(open).not.toHaveBeenCalled();
  expect(invocationsOf("dialog.answered")).toHaveLength(0);
});
