import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/api/dictation", async (orig) => ({ ...(await orig<typeof import("@/api/dictation")>()), ...(await import("@/test/dictation")).fakeDictationApi }));
vi.mock("@/lib/notify", async (orig) => ({ ...(await orig<typeof import("@/lib/notify")>()), notify: vi.fn() }));
vi.mock("./undos", async (orig) => ({ ...(await orig<typeof import("./undos")>()), offerUndo: vi.fn() }));

const { fakeDictation } = await import("@/test/dictation");
const { notify } = await import("@/lib/notify");
const { useSettingsStore } = await import("./settings");
const { learnCorrections, learnedTitle } = await import("./dictationLearning");
const { offerUndo } = await import("./undos");

const settings = (values: Record<string, string>) => {
  useSettingsStore.setState({ snapshot: { values: { "dictation.enabled": "true", "dictation.learn_corrections": "true", ...values }, path: "", revision: 1, loadError: "", issues: [], restartPending: [] } });
};
const sent = [{ written: "Ask Koval Chick.", edited: "Ask Kowalczyk." }];
const settled = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  settings({});
});
afterEach(() => {
  fakeDictation.reset();
  vi.clearAllMocks();
});

const term = (spelling: string) => ({ after: { spelling, misheard: [], learned: true }, before: null });
const undo = { id: "u-1", label: "Learned from your corrections", action: "Undo" };

it("offers the Undo toast, quiet, under the words it learned", async () => {
  fakeDictation.teach({ learned: [term("Kowalczyk")], undo });
  learnCorrections(sent);
  await settled();
  expect(fakeDictation.corrections).toEqual(sent);
  expect(offerUndo).toHaveBeenCalledWith(undo, expect.objectContaining({ title: "Learned “Kowalczyk”", level: "neutral" }));
  expect(vi.mocked(offerUndo).mock.calls[0]?.[1]?.icon).toBeTruthy();
  expect(notify).not.toHaveBeenCalled();
});

it("offers it in the dialog the message went from, as it went", async () => {
  const sheet = document.createElement("div");
  sheet.dataset.slot = "dialog-content";
  sheet.dataset.state = "open";
  document.body.append(sheet);
  fakeDictation.teach({ learned: [term("Kowalczyk")], undo });
  learnCorrections(sent);
  sheet.remove(); // closed before the answer: the toast still belongs to it
  await settled();
  expect(offerUndo).toHaveBeenCalledWith(undo, expect.objectContaining({ madeIn: sheet }));
});

it.each<[string, string[], string]>([
  ["one word", ["Wails"], "Learned “Wails”"],
  ["two words", ["Wails", "Zig"], "Learned “Wails” and “Zig”"],
  ["three words, one twice", ["Wails", "Zig", "Wails", "kubectl"], "Learned “Wails”, “Zig” and “kubectl”"],
])("names %s", (_name, words, title) => {
  expect(learnedTitle(words.map(term))).toBe(title);
});

it("offers nothing without an undo", async () => {
  fakeDictation.teach({ learned: [term("Kowalczyk")], undo: undefined });
  learnCorrections(sent);
  await settled();
  expect(offerUndo).not.toHaveBeenCalled();
});

it("is silent when nothing was learned", async () => {
  learnCorrections(sent);
  await settled();
  expect(offerUndo).not.toHaveBeenCalled();
});

it.each<[string, Record<string, string>, typeof sent]>([
  ["the setting is off", { "dictation.learn_corrections": "false" }, sent],
  ["dictation is off", { "dictation.enabled": "false" }, sent],
  ["nothing was corrected", {}, []],
])("sends no text when %s", (_name, values, corrections) => {
  settings(values);
  learnCorrections(corrections);
  expect(fakeDictation.corrections).toEqual([]);
});
