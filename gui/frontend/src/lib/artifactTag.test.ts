import { describe, expect, it } from "vitest";
import { parsePrompt, projectPrompt, tagLabel, tagToken, type PromptTag } from "./prompt";
import { parseUserMessage, promptCopyText } from "./userMessage";
import { promptPreview } from "./promptRail";

const tag: PromptTag = { tagKind: "artifact", id: "a-0123456789ab", name: "Usage" };

describe("an artifact's tag", () => {
  it("is a named tag: its token, its label and back", () => {
    expect(tagToken(tag)).toBe("[Usage](cf-artifact://a-0123456789ab)");
    expect(parsePrompt("see [Usage](cf-artifact://a-0123456789ab) now")).toEqual([[{ kind: "text", text: "see " }, { kind: "tag", ...tag }, { kind: "text", text: " now" }]]);
    // A label with what a token or the projection cannot hold, and one left blank.
    expect(tagLabel({ ...tag, name: 'Q3 "draft" [old]' })).toBe("Q3 draft old");
    expect(tagLabel({ ...tag, name: " " })).toBe("a-0123456789ab");
  });

  it("goes to Claude as its projection, which the daemon completes", () => {
    expect(projectPrompt("see [Usage](cf-artifact://a-0123456789ab)", () => undefined)).toBe('see [Artifact "Usage" (id a-0123456789ab)]');
  });

  it("leaves a scheme that no kind registered as text", () => {
    expect(parsePrompt("[x](cf-nothing://a-1)")).toEqual([[{ kind: "text", text: "[x](cf-nothing://a-1)" }]]);
  });

  it("is a chip in the sent bubble, copied and previewed as its label", () => {
    const pieces = parseUserMessage('see [Artifact "Usage" (id a-0123456789ab)]', "see [Usage](cf-artifact://a-0123456789ab)", []);
    expect(pieces).toEqual([{ kind: "text", text: "see " }, { kind: "named", tagKind: "artifact", id: "a-0123456789ab", name: "Usage" }]);
    expect(promptCopyText(pieces)).toBe("see Usage");
    expect(promptPreview(pieces)).toBe("see Usage");
  });
});
