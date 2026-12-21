// @vitest-environment node
import { describe, expect, it } from "vitest";
import { citeLink, parseCiteLink } from "./citation";
import { projectPrompt, tagToken } from "./prompt";
import { inlineAttachmentPaths, parseUserMessage, promptCopyText, sentComposerText } from "./userMessage";

const image = (id: string, name: string) => tagToken({ tagKind: "image", id, name });
const file = (projectId: string, path: string) => tagToken({ tagKind: "file", projectId, path });
const skill = (name: string, projectId = "") => tagToken({ tagKind: "skill", name, projectId });

describe("sentComposerText", () => {
  it("replaces image chip ids with their attachment index, keeps other tags", () => {
    const draft = `see ${image("a7", "b.png")} and ${image("a3", "a.png")} in ${file("r1", "src/x.go")} with ${skill("tdd")}\n${image("gone", "c.png")}`;
    const order = ["a3", "a7"];
    const out = sentComposerText(draft, (id) => (order.includes(id) ? order.indexOf(id) : undefined));
    expect(out).toBe(`see ${image("1", "b.png")} and ${image("0", "a.png")} in ${file("r1", "src/x.go")} with ${skill("tdd")}\n${image("x", "c.png")}`);
  });
});

describe("parseUserMessage", () => {
  it("draws tags from the composer's tokens", () => {
    const composer = `The badge is stale, see ${image("0", "pr-badge-stale.png")} Look at ${file("repo-cf", "internal/store/pr/poller.go")} and fix it with ${skill("tdd")}. Keep it.`;
    expect(parseUserMessage("(projected)", composer, ["/att/0a.png"])).toEqual([
      { kind: "text", text: "The badge is stale, see " },
      { kind: "image", name: "pr-badge-stale.png", path: "/att/0a.png" },
      { kind: "text", text: " Look at " },
      { kind: "file", projectId: "repo-cf", path: "internal/store/pr/poller.go" },
      { kind: "text", text: " and fix it with " },
      { kind: "skill", name: "tdd" },
      { kind: "text", text: ". Keep it." },
    ]);
  });

  it("draws thread and pull request tags from the composer's tokens, not from the projected text", () => {
    const thread = tagToken({ tagKind: "thread", id: "s-0123456789ab", name: "Fix resize race" });
    const pr = tagToken({ tagKind: "pr", slug: "alexwaumann/code-foundry", number: 185 });
    const projected = 'see [Thread "Fix resize race" (id s-0123456789ab)] and alexwaumann/code-foundry#185';
    expect(parseUserMessage(projected, `see ${thread} and ${pr}`, [])).toEqual([
      { kind: "text", text: "see " },
      { kind: "thread", id: "s-0123456789ab", name: "Fix resize race" },
      { kind: "text", text: " and " },
      { kind: "pr", slug: "alexwaumann/code-foundry", number: 185 },
    ]);
    // A message sent without the composer's text (the CLI) stays text.
    expect(parseUserMessage(projected, "", [])).toEqual([{ kind: "text", text: projected }]);
    // sentComposerText keeps both tokens as they are.
    expect(sentComposerText(`${thread} ${pr}`, () => undefined)).toBe(`${thread} ${pr}`);
  });

  it("decodes file paths, keeps directories and lines", () => {
    const path = "docs/a b#%.md";
    expect(parseUserMessage("", `${file("r1", path)} and\n${file("r1", "src/")}`, [])).toEqual([
      { kind: "file", projectId: "r1", path },
      { kind: "text", text: " and\n" },
      { kind: "file", projectId: "r1", path: "src/" },
    ]);
  });

  it("never guesses tags from the projected text", () => {
    expect(parseUserMessage("ls /tmp then /review @cf-file://r1/a.go [Image: a.png; ref=/att/a.png]", "", ["/att/a.png"])).toEqual([
      { kind: "text", text: "ls /tmp then /review @cf-file://r1/a.go [Image: a.png; ref=/att/a.png]" },
    ]);
    expect(parseUserMessage("ls /tmp", "ls /tmp", [])).toEqual([{ kind: "text", text: "ls /tmp" }]);
    expect(parseUserMessage("", "", [])).toEqual([]);
  });

  it("an image chip whose attachment was gone has no path", () => {
    const pieces = parseUserMessage("", `${image("x", "shot.png")} and ${image("1", "b.png")} ${image("5", "c.png")}`, ["/att/a.png", "/att/b.png"]);
    expect(pieces[0]).toEqual({ kind: "image", name: "shot.png", path: "" });
    expect(pieces[4]).toEqual({ kind: "image", name: "c.png", path: "" });
    expect([...inlineAttachmentPaths(pieces)]).toEqual(["/att/b.png"]);
  });

  it.each<[string, string, string, "image" | "pdf"]>([
    ["an image", "drop me here.png", "/att/9d08.png", "image"],
    ["a PDF", "my report (1).pdf", "/att/0a1b-2p.pdf", "pdf"],
    ["a macOS screenshot (U+202F before AM)", "Screenshot 2026-10-18 at 10.42.13\u202fAM.png", "/att/c3.png", "image"],
  ])("%s chip whose name has spaces keeps its name and staged path", (_name, name, staged, kind) => {
    const sent = sentComposerText(`Look at ${image("d1", name)} please`, (id) => (id === "d1" ? 0 : undefined));
    const pieces = parseUserMessage("(projected)", sent, [staged]);
    expect(pieces).toEqual([{ kind: "text", text: "Look at " }, { kind, name, path: staged }, { kind: "text", text: " please" }]);
    expect([...inlineAttachmentPaths(pieces)]).toEqual([staged]);
  });

  it("a chip whose staged file is a PDF (Claude got [PDF: …]) is a pdf piece", () => {
    const composer = `Summarize ${image("0", "spec.pdf")} next to ${image("1", "shot.png")} and ${image("x", "gone.pdf")}`;
    const sent = sentComposerText(composer.replace("](cf-attachment://0)", "](cf-attachment://p1)"), (id) => (id === "p1" ? 0 : undefined));
    expect(sent).toBe(`Summarize ${image("0", "spec.pdf")} next to ${image("x", "shot.png")} and ${image("x", "gone.pdf")}`);
    const pieces = parseUserMessage("(projected)", composer, ["/att/0a.pdf", "/att/1b.png"]);
    expect(pieces.filter((p) => p.kind !== "text")).toEqual([
      { kind: "pdf", name: "spec.pdf", path: "/att/0a.pdf" },
      { kind: "image", name: "shot.png", path: "/att/1b.png" },
      { kind: "pdf", name: "gone.pdf", path: "" },
    ]);
    expect([...inlineAttachmentPaths(pieces)]).toEqual(["/att/0a.pdf", "/att/1b.png"]);
  });
});

describe("citations", () => {
  const C = tagToken({ tagKind: "cite", id: "c1" });
  const body = { threadId: "s-1", itemId: "s-1-i9", text: "the branch is pushed", comment: "Is it on main?", start: 23, end: 43, prefix: "pass and ", suffix: ": PR #63" };
  const cite = (id: string) => (id === "c1" ? body : undefined);

  it("sentComposerText replaces the token with the link (dropped without a body)", () => {
    expect(sentComposerText(`${C} ok ${image("a1", "x.png")}`, () => 0, cite)).toBe(`${citeLink(body)} ok ${image("0", "x.png")}`);
    expect(sentComposerText(`${C} ok`, () => 0)).toBe(" ok");
  });

  it("round trip: projected and parsed back into the same citation, from either text", () => {
    const draft = `${C} is that right? ${file("r1", "a.go")}`;
    const text = projectPrompt(draft, () => undefined, cite);
    const composer = sentComposerText(draft, () => undefined, cite);
    const want = [
      { kind: "cite", cite: body },
      { kind: "text", text: " is that right? " },
    ];
    expect(parseUserMessage(text, composer, []).slice(0, 2)).toEqual(want);
    // Without composer text (it equalled the projection, or the CLI sent the link): the link alone still makes the chip.
    expect(parseUserMessage(`${citeLink(body)} is that right?`, "", [])).toEqual([
      { kind: "cite", cite: body },
      { kind: "text", text: " is that right?" },
    ]);
    expect(parseCiteLink(citeLink(body))).toEqual(body);
  });

  it("a link next to a tag and across lines", () => {
    const composer = `${skill("tdd")} ${citeLink(body)}\nnext`;
    expect(parseUserMessage("ignored", composer, [])).toEqual([
      { kind: "skill", name: "tdd" },
      { kind: "text", text: " " },
      { kind: "cite", cite: body },
      { kind: "text", text: "\nnext" },
    ]);
  });

  it("a draft token stored as is (no body) shows nothing", () => {
    expect(parseUserMessage("x", `a ${C} b`, [])).toEqual([{ kind: "text", text: "a  b" }]);
  });
});

describe("promptCopyText", () => {
  const thread = tagToken({ tagKind: "thread", id: "s-0123456789ab", name: "Fix resize race" });
  const pr = tagToken({ tagKind: "pr", slug: "owner/repo", number: 123 });
  const cite = { threadId: "t1", itemId: "a1", text: "Use a mutex.\nOr a channel.", comment: "Which one?", start: 0, end: 25, prefix: "", suffix: "" };
  it.each([
    { name: "plain text as typed", text: "fix it\n\n  then test", composer: "", atts: [], want: "fix it\n\n  then test" },
    { name: "a CLI message: its text", text: "sent from the CLI", composer: "", atts: [], want: "sent from the CLI" },
    {
      name: "skill, file (a line, a directory) and a word right after a tag",
      text: "(projected)",
      composer: `${skill("tdd")}on ${tagToken({ tagKind: "file", projectId: "p", path: "src/a b.ts", line: 3 })} and ${file("p", "docs/")}.`,
      atts: [],
      want: "/tdd on @src/a b.ts#L3 and @docs/.",
    },
    { name: "thread and pull request", text: "(projected)", composer: `read ${thread} and ${pr}`, atts: [], want: "read Fix resize race and owner/repo#123" },
    { name: "an image and a PDF in their places", text: "(projected)", composer: `see ${image("0", "shot.png")} and ${image("1", "spec.pdf")}`, atts: ["/att/0.png", "/att/1.pdf"], want: "see [Image: shot.png] and [PDF: spec.pdf]" },
    { name: "only attachments and whitespace: nothing", text: "(projected)", composer: `${image("0", "shot.png")}  \n${image("1", "b.png")}`, atts: ["/att/0.png", "/att/1.png"], want: "" },
    { name: "a citation: its quote as a blockquote on its own lines, then the comment", text: `Look:${citeLink(cite)}thanks`, composer: "", atts: [], want: "Look:\n> Use a mutex.\n> Or a channel.\n\nWhich one?\nthanks" },
  ])("$name", ({ text, composer, atts, want }) => {
    expect(promptCopyText(parseUserMessage(text, composer, atts))).toBe(want);
  });
});
