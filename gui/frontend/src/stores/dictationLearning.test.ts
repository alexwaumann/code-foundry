import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/api/dictation", async (orig) => ({ ...(await orig<typeof import("@/api/dictation")>()), ...(await import("@/test/dictation")).fakeDictationApi }));
vi.mock("@/lib/notify", async (orig) => ({ ...(await orig<typeof import("@/lib/notify")>()), notify: vi.fn() }));

const { fakeDictation } = await import("@/test/dictation");
const { notify } = await import("@/lib/notify");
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

it("says what was learned, and Undo hands all of it back as it came", async () => {
  const learned = [
    { after: { spelling: "Kowalczyk", misheard: ["koval chick"], learned: true }, before: { spelling: "Kowalczik", misheard: ["koval chick"], learned: true } },
    { after: { spelling: "kubectl", misheard: ["cube cuttle"], learned: false }, before: { spelling: "kubectl", misheard: [], learned: false } },
    { after: { spelling: "Wails", misheard: [], learned: true }, before: null },
  ];
  fakeDictation.teach(learned);
  learnCorrections(sent);
  await settled();
  expect(fakeDictation.corrections).toEqual(sent);
  const notice = vi.mocked(notify).mock.lastCall?.[0];
  expect(notice).toMatchObject({ level: "neutral", title: "Learned “Kowalczyk”, “kubectl” and “Wails”" });
  expect(fakeDictation.unlearned).toEqual([]);
  notice?.action?.onClick();
  expect(fakeDictation.unlearned).toEqual([learned]);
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
