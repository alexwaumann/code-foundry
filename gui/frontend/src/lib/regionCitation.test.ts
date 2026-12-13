import { describe, expect, it } from "vitest";
import { citeLink, citeToken, parseCiteLink, splitCiteLinks, validRegion, type CitationBody, type CitationRegion } from "./citation";
import { citationIds, prepareCitations, projectPrompt, removeCitation } from "./prompt";
import { inlineAttachmentPaths, parseUserMessage, sentComposerText } from "./userMessage";
import { draftOfSent } from "./failedPrompt";

const crop: CitationRegion = {
  tag: "svg",
  path: [1, 3],
  box: [0.3, 0.4, 0.1, 0.6],
  label: "Errors",
  context: "Release A vs B",
  stagedPath: "/stage/spike.png",
};
const quote: CitationBody = { threadId: "t/1", itemId: "i1", text: "branch", start: 1, end: 7, prefix: "a", suffix: "!", comment: "" };
const area: CitationBody = { ...quote, itemId: "i2", start: 0, end: 0, text: crop.label, comment: "Why here?", region: crop };
const bodies = new Map([
  ["c1", quote],
  ["c2", area],
]);
const draft = `Compare ${citeToken("c2")} with ${citeToken("c1")}`;

describe("region citations", () => {
  it("sends the user's words with ordered references, keeping ordinary attachments first", () => {
    const paths = ["/stage/ordinary.png"];
    const resolve = prepareCitations(draft, (id) => bodies.get(id), paths);
    const prompt = projectPrompt(draft, () => undefined, resolve);
    expect(prompt).toContain("Compare [1] with [2]\n\nReferences");
    expect(prompt).toContain("[1] [Image: citation-1.png; ref=/stage/spike.png]");
    expect(prompt).toContain('"attachment":2');
    expect(prompt).toContain('"context":"Release A vs B"');
    expect(prompt).toContain('"note":"Why here?"');
    expect(prompt).toContain('[2] {"source":{"thread":"t/1","item":"i1"},"quote":"branch","before":"a","after":"!"}');
    expect(paths).toEqual(["/stage/ordinary.png", crop.stagedPath]);
    expect(area.region?.image).toBeUndefined();
  });

  it("stores an index, restores the preview and keeps the crop out of the loose attachment tiles", () => {
    const attachments = ["/stage/ordinary.png"];
    const resolve = prepareCitations(draft, (id) => bodies.get(id), attachments);
    const composerText = sentComposerText(draft, () => undefined, resolve);
    expect(decodeURIComponent(composerText)).not.toContain("/stage");
    const pieces = parseUserMessage("agent prose", composerText, attachments);
    expect(inlineAttachmentPaths(pieces)).toEqual(new Set([crop.stagedPath]));
    expect(pieces[1]).toMatchObject({ kind: "cite", cite: { region: { ...crop, image: 1 } } });
    let i = 0;
    const restored = draftOfSent(
      { text: "agent prose", composerText, attachments },
      () => undefined,
      () => "c" + String(++i),
    );
    expect(citationIds(restored.text)).toEqual(["c1", "c2"]);
    expect(restored.citations[0]?.region?.stagedPath).toBe(crop.stagedPath);
    const paths: string[] = [];
    const afterRemoval = removeCitation(restored.text, 0);
    const resolveAgain = prepareCitations(afterRemoval, (id) => restored.citations.find((c) => c.id === id), paths);
    expect(projectPrompt(afterRemoval, () => undefined, resolveAgain)).toEqual("Compare with " + citeLink(quote));
    expect(paths).toEqual([]);
  });

  it("a pasted second copy reuses the bytes but gets the next number", () => {
    const paths: string[] = [];
    const repeated = `${citeToken("c2")} ${citeToken("c2")}`;
    const resolve = prepareCitations(repeated, (id) => bodies.get(id), paths);
    expect(projectPrompt(repeated, () => undefined, resolve)).toMatch(/^\[1\] \[2\]/);
    expect(paths).toEqual([crop.stagedPath]);
    expect(removeCitation(repeated, 1)).toBe(citeToken("c2"));
  });

  it("never accepts a local path supplied by a link, or sends without its crop", () => {
    const link = citeLink(quote).slice(0, -1) + "&area=" + encodeURIComponent(JSON.stringify(crop)) + ")";
    expect(parseCiteLink(link)).toBeNull();
    expect(splitCiteLinks(link)).toEqual([{ kind: "text", text: link }]);
    const unresolved = parseCiteLink(citeLink(area));
    expect(unresolved?.region?.stagedPath).toBeUndefined();
    expect(() => prepareCitations(citeToken("c2"), () => unresolved ?? undefined, [])).toThrow("no longer available");
  });

  it.each([
    { box: [0, 0, 0, 1] },
    { box: [0, 0, 1] },
    { box: [0.2, 0, 1, 1] },
    { box: [0, NaN, 1, 1] },
    { image: -1 },
    { image: 0.2 },
    { path: [-1] },
    { path: ["div"] },
    { path: Array.from({ length: 129 }, () => 0) },
  ])("rejects invalid coordinates or indices %j", (part) => {
    expect(validRegion({ ...crop, ...part })).toBe(false);
  });
});
