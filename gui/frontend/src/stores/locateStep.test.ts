import { beforeEach, expect, it, vi } from "vitest";
import type { ProjectView } from "@/api/project";

vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
vi.mock("@/api/events", async (orig) => ({ ...(await orig<typeof import("@/api/events")>()), currentClientId: () => "w1" }));
const notify = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notify", () => ({ notify, notifyProgress: vi.fn(), dismissNotice: vi.fn() }));

const { daemon, invocationsOf, refuse, resetDaemon } = await import("@/test/daemonFakes");
const { closeAsked } = await import("./askedDialog");
const { LOCATE_COMMAND, presentAskedLocate } = await import("./locateStep");
const { paletteAnswers, takePaletteAsk } = await import("./paletteAsk");
const { useProjectsStore } = await import("./projects");
const { useUiStore } = await import("./ui");

const asked = { id: "d1", window: "w1", project: "p1" };
const answers = () => invocationsOf("dialog.answered").map((i) => [i.args.answer, i.args.value].filter(Boolean).join(":"));
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  resetDaemon();
  notify.mockClear();
  useUiStore.getState().closePalette();
  useProjectsStore.setState({ byId: { p1: { id: "p1", name: "repo" } as ProjectView }, order: ["p1"] });
  // Whatever an earlier test left carried is answered here, before this one counts.
  presentAskedLocate({ id: "d0", window: "w1", project: "p1" });
  useUiStore.getState().closePalette();
  resetDaemon();
});

// The folder step is the palette at project.locate's prompt with the project in its context, as
// Locate Project Folder… opens after the project is picked.
it("opens the palette at the command's prompt for the project", () => {
  presentAskedLocate(asked);
  const { palette } = useUiStore.getState();
  expect([palette.open, palette.commandName, palette.context?.activeProjectId]).toEqual([true, LOCATE_COMMAND, "p1"]);
  expect(paletteAnswers(LOCATE_COMMAND)).toBe(true);
  expect(answers()).toEqual([]);
});

// Escape, a click outside and going back out of the step all close the palette; ⌘K afresh opens
// it on the command list, without the project. Each is the user's close.
it.each([
  ["a close", () => { useUiStore.getState().closePalette(true); }],
  ["⌘K afresh", () => { useUiStore.getState().openPalette(); }],
  ["Go to Pull Request from the list", () => { useUiStore.getState().jumpToPullRequests("#"); }],
])("%s answers the ask as closed", async (_what, close) => {
  presentAskedLocate(asked);
  close();
  await settle();
  expect(answers()).toEqual(["declined"]);
  expect(paletteAnswers(LOCATE_COMMAND)).toBe(false);
});

it("the palette's run is the answer: it carries the ask, and its close says nothing", async () => {
  presentAskedLocate(asked);
  const run = takePaletteAsk(LOCATE_COMMAND);
  expect(run).not.toBeNull();
  useUiStore.getState().closePalette();
  await run?.({ project: "p1", path: "~/moved" }, {} as never);
  expect(invocationsOf(LOCATE_COMMAND).map((i) => i.args)).toEqual([{ project: "p1", path: "~/moved", dialog: "d1", window: "w1" }]);
  await settle();
  expect(answers()).toEqual([]);
});

// The daemon leaves the caller waiting after a refused run from the dialog: the window tells it
// the user closed the step after that refusal, which a page keeps quiet about. The palette's toast
// is the one telling.
it("a refused run is toasted once and answers refused with the daemon's words", async () => {
  daemon.handlers.set(LOCATE_COMMAND, () => {
    throw refuse("/Users/me/other is another repository");
  });
  presentAskedLocate(asked);
  const run = takePaletteAsk(LOCATE_COMMAND);
  useUiStore.getState().closePalette();
  await run?.({ project: "p1", path: "~/other" }, {} as never);
  await settle();
  expect(answers()).toEqual(["refused:/Users/me/other is another repository"]);
  expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ level: "error", title: "Could not locate the project folder", description: "/Users/me/other is another repository" }));
});

it("the project removed while the step shows closes it, and the caller hears gone", async () => {
  presentAskedLocate(asked);
  useProjectsStore.setState({ byId: {}, order: [] });
  await settle();
  expect(useUiStore.getState().palette.open).toBe(false);
  expect(answers()).toEqual(["gone:the project was removed while its folder step was open"]);
});

it("the caller going closes the step, and it answers nothing", async () => {
  presentAskedLocate(asked);
  closeAsked({ id: "d1", window: "w1" });
  await settle();
  expect(useUiStore.getState().palette.open).toBe(false);
  expect(answers()).toEqual([]);
});

it.each([
  ["a project the window does not list", { project: "p9" }, false, ["declined:the window does not list that project yet"]],
  ["the palette open already", {}, true, ["busy"]],
])("%s: the step does not open", async (_what, extra, open, want) => {
  if (open) useUiStore.getState().openPalette();
  presentAskedLocate({ ...asked, ...extra });
  await settle();
  expect(answers()).toEqual(want);
  expect(paletteAnswers(LOCATE_COMMAND)).toBe(false);
});
