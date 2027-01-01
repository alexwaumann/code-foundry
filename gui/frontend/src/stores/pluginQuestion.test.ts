import { beforeEach, expect, it, vi } from "vitest";

vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
vi.mock("@/api/events", async (orig) => ({ ...(await orig<typeof import("@/api/events")>()), currentClientId: () => "w1" }));
const notify = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notify", () => ({ notify, notifyProgress: vi.fn(), dismissNotice: vi.fn() }));

const { invocationsOf, resetDaemon } = await import("@/test/daemonFakes");
const { showQuestion } = await import("./pluginQuestion");
const { closeAsked } = await import("./askedDialog");
const { answerButton, answerConfirm, requestConfirm, useConfirmStore } = await import("./confirm");

const buttons = JSON.stringify([{ id: "discard", label: "Discard", destructive: true }, { id: "save", label: "Save" }]);
const params = (id: string, window = "w1") => ({ id, window, title: "Save the notes?", text: "They are **not** saved.", buttons });
const answers = () => invocationsOf("dialog.answered").map((i) => i.args);
const settled = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  resetDaemon();
  notify.mockClear();
  useConfirmStore.setState({ pending: null });
});

// The window that the daemon names shows the question, in Markdown with its buttons, guarded, and
// answers with the button the user pressed, or declined with how they closed it.
it.each([
  ["a button", () => { answerButton("save"); }, { answer: "done", value: "save" }],
  ["cancel", () => { answerConfirm(false, "cancel"); }, { answer: "declined", value: "cancel" }],
  ["escape", () => { answerConfirm(false, "escape"); }, { answer: "declined", value: "escape" }],
  ["closed", () => { answerConfirm(false); }, { answer: "declined", value: "close" }],
])("answers %s", async (_, answer, want) => {
  showQuestion(params("q1"));
  expect(useConfirmStore.getState().pending).toMatchObject({ title: "Save the notes?", message: "They are **not** saved.", markdown: true, guarded: true, buttons: [{ id: "discard", label: "Discard", destructive: true }, { id: "save", label: "Save", destructive: false }] });
  answer();
  await vi.waitFor(() => {
    expect(answers()).toEqual([{ dialog: "q1", window: "w1", ...want }]);
  });
});

// What the daemon checked goes through as it wrote it; what is left out, or it did not write, stays out.
it("shows its subtitle, notice, Cancel's label, place and ways to close", () => {
  showQuestion({ ...params("q1"), subtitle: "notes.md", notice: JSON.stringify({ tone: "warning", text: "Not pushed." }), cancelLabel: "Keep", position: "center", dismissOnEscape: "false", dismissOnOutsideClick: "false", child: "true" });
  expect(useConfirmStore.getState().pending).toMatchObject({ subtitle: "notes.md", notice: { tone: "warning", text: "Not pushed." }, cancelLabel: "Keep", centered: true, dismissOnEscape: false, dismissOnOutsideClick: false, child: true });
  answerConfirm(false);
  showQuestion({ ...params("q2"), notice: JSON.stringify({ tone: "loud", text: "x" }), position: "upper", dismissOnEscape: "true" });
  const p = useConfirmStore.getState().pending;
  for (const key of ["subtitle", "notice", "cancelLabel", "centered", "dismissOnEscape", "dismissOnOutsideClick", "child"]) expect(p).not.toHaveProperty(key);
});

it("is for the window the daemon names alone", () => {
  showQuestion(params("q1", "w2"));
  expect(useConfirmStore.getState().pending).toBeNull();
});

// Taken back (its plugin stopped): down without an answer, with a word of why only if the user saw it.
it("closes when the daemon takes it back, and says why only if it was on screen", async () => {
  showQuestion(params("q1"));
  closeAsked({ id: "q1", window: "w1", said: "Notes stopped, so its question closed." });
  expect(useConfirmStore.getState().pending).toBeNull();
  expect(notify).toHaveBeenCalledWith({ level: "info", title: "Notes stopped, so its question closed." });
  void requestConfirm({ title: "Remove", message: "Remove it?", confirmLabel: "Remove" });
  showQuestion(params("q2"));
  closeAsked({ id: "q2", window: "w1", said: "Releases stopped, so its question closed." });
  expect(notify).toHaveBeenCalledTimes(1);
  answerConfirm(false);
  await settled();
  expect(useConfirmStore.getState().pending).toBeNull();
  expect(answers()).toEqual([]);
});
