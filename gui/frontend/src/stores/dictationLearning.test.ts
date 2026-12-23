import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/api/dictation", async (orig) => ({ ...(await orig<typeof import("@/api/dictation")>()), ...(await import("@/test/dictation")).fakeDictationApi }));
vi.mock("@/lib/notify", async (orig) => ({ ...(await orig<typeof import("@/lib/notify")>()), notify: vi.fn() }));
vi.mock("./commands", () => ({ runCommandForResult: vi.fn(() => Promise.resolve({})) }));

const { fakeDictation } = await import("@/test/dictation");
const { notify } = await import("@/lib/notify");
const { runCommandForResult } = await import("./commands");
const { useSettingsStore } = await import("./settings");
const { learnCorrections } = await import("./dictationLearning");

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

it("says what was learned, and Undo takes it back, the newest first", async () => {
  fakeDictation.teach([
    { spelling: "Kowalczyk", before: null },
    { spelling: "kubectl", before: { spelling: "kubectl", misheard: ["cube cuttle", "cube control"] } },
    { spelling: "Wails", before: { spelling: "Whales", misheard: [] } },
  ]);
  learnCorrections(sent);
  await settled();
  expect(fakeDictation.corrections).toEqual(sent);
  const notice = vi.mocked(notify).mock.lastCall?.[0];
  expect(notice).toMatchObject({ level: "neutral", title: "Learned “Kowalczyk”, “kubectl” and “Wails”" });
  notice?.action?.onClick();
  await settled();
  expect(vi.mocked(runCommandForResult).mock.calls.map(([name, args]) => [name, args])).toEqual([
    ["dictation.vocabulary.edit", { term: "Wails", spelling: "Whales", misheard: "" }],
    ["dictation.vocabulary.edit", { term: "kubectl", spelling: "kubectl", misheard: "cube cuttle\ncube control" }],
    ["dictation.vocabulary.remove", { term: "Kowalczyk" }],
  ]);
});

it("is silent when nothing was learned", async () => {
  learnCorrections(sent);
  await settled();
  expect(notify).not.toHaveBeenCalled();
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
