import { afterEach, describe, expect, it, vi } from "vitest";
import { getDraft, useComposeStore } from "./compose";
import { insertPrompt, onPromptInserted } from "./promptHistory";

afterEach(() => {
  useComposeStore.setState({ drafts: {} });
});

describe("onPromptInserted", () => {
  it("hears each prompt put in a draft, after the draft holds it, until unsubscribed", () => {
    const heard: string[] = [];
    const off = onPromptInserted((key) => {
      heard.push(`${key}=${getDraft(key).text}`);
    });
    const other = vi.fn();
    const offOther = onPromptInserted(other);
    insertPrompt("repo-cf", { text: "Fix the flaky test", composerText: "" } as Parameters<typeof insertPrompt>[1]);
    expect(heard).toEqual(["repo-cf=Fix the flaky test"]);
    expect(other).toHaveBeenCalledWith("repo-cf");
    off();
    insertPrompt("repo-cf", { text: "Again", composerText: "" } as Parameters<typeof insertPrompt>[1]);
    expect(heard).toHaveLength(1);
    expect(other).toHaveBeenCalledTimes(2);
    offOther();
  });
});
