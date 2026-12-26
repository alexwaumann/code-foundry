// @vitest-environment jsdom
import { act, render } from "@testing-library/react";
import { useRef, type RefObject } from "react";
import { describe, expect, it, vi } from "vitest";
import type { CompletionGroup } from "@/lib/completion";
import type { CompletionKey, EditorTrigger, PromptEditorHandle } from "./PromptEditor";
import { prEnterPicks } from "@/lib/tagCandidates";
import { useCompletion, type Completion, type CompletionSource } from "./useCompletion";

const rows = (n: number, char: "/" | "@" = "@"): CompletionGroup[] => [
  {
    key: "r1",
    heading: null,
    items: Array.from({ length: n }, (_, i) => ({
      key: String(i),
      label: `f${String(i)}`,
      detail: "",
      tag: char === "@" ? { tagKind: "file" as const, projectId: "r1", path: `f${String(i)}` } : { tagKind: "skill" as const, projectId: "r1", name: `s${String(i)}` },
    })),
  },
];

const files = (over: Partial<CompletionSource>): CompletionSource => ({
  char: "@",
  label: "Files",
  available: true,
  groups: [],
  query: null,
  searching: false,
  emptyText: "No files match",
  ...over,
});

const skills = (n: number, query: string): CompletionSource => ({
  char: "/",
  label: "Skills",
  available: true,
  groups: rows(n, "/"),
  query,
  searching: false,
  emptyText: "No skills match",
});

function setup(trigger: EditorTrigger, source: CompletionSource) {
  const insertTag = vi.fn();
  const insertText = vi.fn();
  const out: { current: Completion | null } = { current: null };
  let trig = trigger;
  function Harness({ src, at }: { src: CompletionSource; at: EditorTrigger }) {
    const editorRef = useRef({ insertTag, insertText } as unknown as PromptEditorHandle) as RefObject<PromptEditorHandle | null>;
    // oxlint-disable-next-line react/immutability -- the harness hands the hook result out to the test
    out.current = useCompletion(at, () => undefined, src, editorRef);
    return null;
  }
  const view = render(<Harness src={source} at={trig} />);
  const c = () => {
    if (!out.current) throw new Error("not rendered");
    return out.current;
  };
  return {
    c,
    insertTag,
    insertText,
    update: (src: CompletionSource, next: EditorTrigger = trig) => {
      trig = next;
      view.rerender(<Harness src={src} at={trig} />);
    },
    key: (k: CompletionKey) => {
      let handled = false;
      act(() => {
        handled = c().onKey(k);
      });
      return handled;
    },
  };
}

const AT: EditorTrigger = { char: "@", query: "READ", from: 8, to: 13 };

describe("useCompletion with an asynchronous source: keys before and after the answer", () => {
  type Step = { key: CompletionKey; handled: boolean } | { answer: Partial<CompletionSource> };
  it.each<[string, Step[], Completion["show"]]>([
    [
      "Enter before the first answer is swallowed; the answer opens the list; Enter inserts",
      [{ key: "enter", handled: true }, { answer: { query: "READ", groups: rows(1) } }, { key: "enter", handled: true }],
      "list",
    ],
    [
      "Escape before the first answer dismisses: the answer does not open the card, Enter passes through",
      [{ key: "escape", handled: true }, { answer: { query: "READ", groups: rows(1) } }, { key: "enter", handled: false }],
      "none",
    ],
    [
      "Escape before the first answer, then an older query's answer: still closed",
      [{ key: "escape", handled: true }, { answer: { query: "REA", groups: rows(2) } }, { key: "enter", handled: false }],
      "none",
    ],
    [
      "a failed search answers with no matches: Enter closes the card, the next one passes through",
      [{ key: "enter", handled: true }, { answer: { query: "READ", groups: [] } }, { key: "enter", handled: true }, { key: "enter", handled: false }],
      "none",
    ],
    [
      // Closing it would make the next Enter send the half-typed reference.
      "a slow answer says Searching…: Enter waits there too; the answer opens the list",
      [{ answer: { searching: true } }, { key: "enter", handled: true }, { key: "enter", handled: true }, { answer: { query: "READ", groups: rows(1) } }],
      "list",
    ],
    [
      "rows read for other sources (settling): shown, Enter and Tab wait; Escape dismisses as ever",
      [{ answer: { query: "READ", groups: rows(2), settling: true } }, { key: "enter", handled: true }, { key: "tab", handled: true }, { key: "escape", handled: true }, { key: "enter", handled: false }],
      "none",
    ],
    [
      "rows read for other sources with no match: Enter waits rather than close the card",
      [{ answer: { query: "READ", groups: [], settling: true } }, { key: "enter", handled: true }, { answer: { query: "READ", groups: rows(1) } }],
      "list",
    ],
    ["a source that offers nothing: no card, Enter passes through at once", [{ answer: { available: false } }, { key: "enter", handled: false }], "none"],
    ["Tab and the arrows before the first answer pass through", [{ key: "tab", handled: false }, { key: "down", handled: false }], "none"],
  ])("%s", (_name, steps, show) => {
    const t = setup(AT, files({}));
    expect(t.c().show).toBe("none");
    for (const step of steps) {
      if ("answer" in step) t.update(files(step.answer));
      else expect(t.key(step.key)).toBe(step.handled);
    }
    expect(t.c().show).toBe(show);
  });

  it("once a trigger is answered, typing on keeps the last answer's rows until the next lands; Enter and Tab wait for it", () => {
    const t = setup({ ...AT, query: "REA" }, files({ query: "REA", groups: rows(2) }));
    expect(t.c().show).toBe("list");
    t.update(files({ query: "REA", groups: rows(2) }), AT); // READ typed, its answer not in yet
    expect(t.c().show).toBe("list");
    // READ's answer may rank another file first: neither key picks from REA's, nor sends.
    expect(t.key("enter")).toBe(true);
    expect(t.key("tab")).toBe(true);
    expect(t.insertTag).not.toHaveBeenCalled();
    t.update(files({ query: "READ", groups: rows(1) }), AT);
    expect(t.key("enter")).toBe(true);
    expect(t.insertTag).toHaveBeenCalledTimes(1);
  });

  it("a click picks the row it is on, also from the last answer's rows", () => {
    const t = setup({ ...AT, query: "REA" }, files({ query: "REA", groups: rows(2) }));
    t.update(files({ query: "REA", groups: rows(2) }), AT);
    act(() => {
      t.c().insert(1);
    });
    expect(t.insertTag).toHaveBeenCalledWith({ from: 8, to: 13 }, { tagKind: "file", projectId: "r1", path: "f1" });
  });

  it("a new trigger is not answered by another trigger's answer for the same position's old query", () => {
    const t = setup(AT, files({ query: "zzz", groups: rows(2) }));
    expect(t.c().show).toBe("none");
    expect(t.key("enter")).toBe(true); // waiting
  });
});

describe("useCompletion with skills (unchanged by the file source)", () => {
  const SL: EditorTrigger = { char: "/", query: "de", from: 0, to: 3 };
  it.each<[string, number, CompletionKey[], boolean[], Completion["show"], number | null]>([
    ["arrows wrap, Enter inserts the selected row", 3, ["up", "enter"], [true, true], "list", 2],
    ["Tab inserts", 2, ["down", "tab"], [true, true], "list", 1],
    ["Escape dismisses, then Enter passes through", 2, ["escape", "enter"], [true, false], "none", null],
    ["no match: Tab passes through, Enter closes, then passes through", 0, ["tab", "enter", "enter"], [false, true, false], "none", null],
  ])("%s", (_name, n, keys, handled, show, inserted) => {
    const t = setup(SL, skills(n, "de"));
    expect(keys.map((k) => t.key(k))).toEqual(handled);
    expect(t.c().show).toBe(show);
    if (inserted === null) expect(t.insertTag).not.toHaveBeenCalled();
    else expect(t.insertTag).toHaveBeenCalledWith({ from: 0, to: 3 }, { tagKind: "skill", projectId: "r1", name: `s${String(inserted)}` });
  });
});

describe("useCompletion with a running thread's slash commands", () => {
  it("a built-in row inserts its plain text, a skill row its tag", () => {
    const groups: CompletionGroup[] = [
      { key: "~", heading: { kind: "user" }, items: [{ key: "commit", label: "/commit", detail: "", tag: { tagKind: "skill", projectId: "", name: "commit" } }] },
      { key: "claude", heading: { kind: "label", text: "Claude Code" }, items: [{ key: "compact", label: "/compact", hint: "<instructions>", detail: "", tag: "/compact" }] },
    ];
    const src: CompletionSource = { ...skills(0, "co"), label: "Slash commands", groups, emptyText: "No commands match" };
    const t = setup({ char: "/", query: "co", from: 4, to: 7 }, src);
    expect(t.key("down")).toBe(true);
    expect(t.key("enter")).toBe(true);
    expect(t.insertText).toHaveBeenCalledWith({ from: 4, to: 7 }, "/compact");
    expect(t.insertTag).not.toHaveBeenCalled();
    expect(t.key("up")).toBe(true);
    expect(t.key("tab")).toBe(true);
    expect(t.insertTag).toHaveBeenCalledWith({ from: 4, to: 7 }, { tagKind: "skill", projectId: "", name: "commit" });
  });
});

describe("useCompletion with a quiet source (the # pull requests)", () => {
  const HASH: EditorTrigger = { char: "#", query: "18", from: 4, to: 7 };
  const pr = (number: number) => ({ key: String(number), label: `#${String(number)}`, detail: "", tag: { tagKind: "pr" as const, slug: "o/r", number } });
  const prs = (numbers: readonly number[], query: string): CompletionSource => ({
    char: "#",
    label: "Pull requests",
    available: true,
    groups: numbers.length === 0 ? [] : [{ key: "prs", heading: null, items: numbers.map(pr) }],
    query,
    searching: false,
    emptyText: "",
    quietEmpty: true,
    enterPicks: prEnterPicks,
  });

  it("#18 with #187 listed: Enter closes the card and passes through (sends as typed)", () => {
    const t = setup(HASH, prs([187, 188], "18"));
    expect(t.c().show).toBe("list");
    expect(t.key("enter")).toBe(false);
    expect(t.insertTag).not.toHaveBeenCalled();
    expect(t.c().show).toBe("none");
  });

  it("#187 typed exactly: Enter inserts that pull request's tag", () => {
    const t = setup({ ...HASH, query: "187", to: 8 }, prs([187, 1870], "187"));
    expect(t.key("enter")).toBe(true);
    expect(t.insertTag).toHaveBeenCalledWith({ from: 4, to: 8 }, { tagKind: "pr", slug: "o/r", number: 187 });
  });

  it("arrow down then Enter inserts the highlighted row; arrow up back to the first picks it too", () => {
    const t = setup(HASH, prs([187, 188], "18"));
    expect(t.key("down")).toBe(true);
    expect(t.key("enter")).toBe(true);
    expect(t.insertTag).toHaveBeenLastCalledWith({ from: 4, to: 7 }, { tagKind: "pr", slug: "o/r", number: 188 });
    const u = setup(HASH, prs([187, 188], "18"));
    u.key("down");
    u.key("up");
    expect(u.key("enter")).toBe(true);
    expect(u.insertTag).toHaveBeenLastCalledWith({ from: 4, to: 7 }, { tagKind: "pr", slug: "o/r", number: 187 });
  });

  it("Tab and a click always pick", () => {
    const t = setup(HASH, prs([187, 188], "18"));
    expect(t.key("tab")).toBe(true);
    expect(t.insertTag).toHaveBeenLastCalledWith({ from: 4, to: 7 }, { tagKind: "pr", slug: "o/r", number: 187 });
    const u = setup(HASH, prs([187, 188], "18"));
    act(() => {
      u.c().insert(1);
    });
    expect(u.insertTag).toHaveBeenLastCalledWith({ from: 4, to: 7 }, { tagKind: "pr", slug: "o/r", number: 188 });
  });

  it("a title query: Enter passes through unless the arrow keys moved", () => {
    const t = setup({ ...HASH, query: "fix" }, prs([187], "fix"));
    expect(t.key("enter")).toBe(false);
    expect(t.insertTag).not.toHaveBeenCalled();
  });

  it("nothing matching shows no card, and Enter, Tab and Escape pass through (the text stays, Enter sends)", () => {
    const t = setup({ ...HASH, query: "999" }, prs([], "999"));
    expect(t.c().show).toBe("none");
    expect(t.key("enter")).toBe(false);
    expect(t.key("tab")).toBe(false);
    expect(t.key("escape")).toBe(false);
    expect(t.insertTag).not.toHaveBeenCalled();
  });

  it("enterRow says which row Enter inserts, the same rule the key follows", () => {
    // #18 with #187 listed: Enter sends, no row.
    const t = setup(HASH, prs([187, 188], "18"));
    expect(t.c().enterRow).toBeNull();
    // An arrow is intent: the highlighted row.
    t.key("down");
    expect(t.c().enterRow).toBe(1);
    // The query changed after the arrow: intent is gone with it.
    t.update(prs([187], "fix"), { ...HASH, query: "fix" });
    expect(t.c().show).toBe("list");
    expect(t.c().enterRow).toBeNull();
    // #187 typed exactly: that row.
    expect(setup({ ...HASH, query: "187", to: 8 }, prs([187, 1870], "187")).c().enterRow).toBe(0);
    // A closed card: no row.
    expect(setup({ ...HASH, query: "999" }, prs([], "999")).c().enterRow).toBeNull();
  });

  it("a source without enterPicks: Enter always inserts the highlighted row", () => {
    const t = setup({ char: "/", query: "de", from: 0, to: 3 }, skills(3, "de"));
    expect(t.c().enterRow).toBe(0);
    t.key("up");
    expect(t.c().enterRow).toBe(2);
  });

  it("a pool not loaded yet: no card, Enter passes through", () => {
    const t = setup(HASH, { ...prs([], "18"), available: false });
    expect(t.c().show).toBe("none");
    expect(t.key("enter")).toBe(false);
  });
});

describe("useCompletion: rows that change under the same query keep the highlighted row", () => {
  const SL: EditorTrigger = { char: "/", query: "re", from: 0, to: 3 };
  const item = (name: string) => ({ key: name, label: `/${name}`, detail: "", tag: { tagKind: "skill" as const, projectId: "r1", name } });
  const listed = (names: readonly string[]): CompletionSource => ({ ...skills(0, "re"), groups: [{ key: "r1", heading: null, items: names.map(item) }] });

  it.each<[string, string[], string[], number, string]>([
    ["more rows arrive above it", ["a", "b"], ["new", "a", "b"], 2, "b"],
    ["the same rows in another order", ["a", "b", "c"], ["c", "b", "a"], 1, "b"],
    ["its row is gone: the first", ["a", "b"], ["c", "a"], 0, "c"],
  ])("%s", (_name, before, after, selected, inserted) => {
    const t = setup(SL, listed(before));
    t.key("down"); // b
    t.update(listed(after));
    expect(t.c().selected).toBe(selected);
    expect(t.key("enter")).toBe(true);
    expect(t.insertTag).toHaveBeenCalledWith({ from: 0, to: 3 }, { tagKind: "skill", projectId: "r1", name: inserted });
  });

  it("a new query starts at the first row", () => {
    const t = setup(SL, listed(["a", "b"]));
    t.key("down");
    t.update({ ...listed(["a", "b"]), query: "rev" }, { ...SL, query: "rev", to: 4 });
    expect(t.c().selected).toBe(0);
  });

  it("a click's row is kept too", () => {
    const t = setup(SL, listed(["a", "b"]));
    act(() => {
      t.c().select(1);
    });
    t.update(listed(["new", "a", "b"]));
    expect(t.c().selected).toBe(2);
  });

  it("the # card keeps the arrow keys' intent with the row", () => {
    const pr = (number: number) => ({ key: String(number), label: `#${String(number)}`, detail: "", tag: { tagKind: "pr" as const, slug: "o/r", number } });
    const prs = (numbers: readonly number[]): CompletionSource => ({
      char: "#",
      label: "Pull requests",
      available: true,
      groups: [{ key: "prs", heading: null, items: numbers.map(pr) }],
      query: "18",
      searching: false,
      emptyText: "",
      quietEmpty: true,
      enterPicks: prEnterPicks,
    });
    const t = setup({ char: "#", query: "18", from: 4, to: 7 }, prs([187, 188]));
    t.key("down");
    t.update(prs([180, 187, 188]));
    expect(t.c().enterRow).toBe(2);
    expect(t.key("enter")).toBe(true);
    expect(t.insertTag).toHaveBeenLastCalledWith({ from: 4, to: 7 }, { tagKind: "pr", slug: "o/r", number: 188 });
  });
});
