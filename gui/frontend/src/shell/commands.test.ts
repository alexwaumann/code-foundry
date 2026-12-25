import { beforeEach, expect, it, vi } from "vitest";

const runCommandForResult = vi.hoisted(() => vi.fn());
vi.mock("@/stores/commands", () => ({ runCommandForResult }));

import { runLayoutCommand } from "./commands";

beforeEach(() => { runCommandForResult.mockReset(); });

it.each([
  ["what the commit says", { resultJson: '{"revision":7,"changed":false,"tabId":"t-1"}', layoutRevision: 7 }, { revision: 7, changed: false, tabId: "t-1" }],
  ["the response's revision when the JSON is another one", { resultJson: '{"existing":true,"focused":true}', layoutRevision: 8 }, { revision: 8, changed: true }],
  ["and its tab (composer.open)", { resultJson: '{"existing":false,"focused":true}', layoutRevision: 9, layoutTab: "t-c" }, { revision: 9, changed: true, tabId: "t-c" }],
  ["nothing changed without either", { resultJson: "" }, { revision: 0, changed: false }],
  ["null for a refusal", null, null],
])("gives a layout verb's result: %s", async (_, response, want) => {
  runCommandForResult.mockResolvedValue(response);
  expect(await runLayoutCommand("thread.open", { thread: "s-1" })).toEqual(want);
});
