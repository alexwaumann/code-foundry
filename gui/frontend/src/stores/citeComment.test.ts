import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Citation, CitationBody } from "@/lib/citation";
import { getEditing, getOpenComment, openComment, registerCiteTarget, setCommentText, useCiteStore, type OpenComment } from "./cite";
import { cancelComment, editChip, releaseEdit, saveComment } from "./citeComment";
import { clearDraft, findCitation, putCitation, useComposeStore } from "./compose";

const A = "thread:s-a";
const B = "thread:s-b";

const body = (text: string): CitationBody => ({ threadId: "s-a", itemId: "i1", text, comment: "", start: 0, end: text.length, prefix: "", suffix: "" });
const fresh = (text: string): OpenComment => ({ anchor: { itemId: "i1", start: 0, end: text.length, x: 10 }, body: body(text), editId: null, tint: "cf-cite-held" });
const chip = (id: string, text: string, comment = ""): Citation => ({ ...body(text), id, comment });
const editOf = (c: Citation): OpenComment => ({ anchor: { itemId: "i1", start: 0, end: c.text.length, x: "end" }, body: c, editId: c.id, tint: "cf-cite-mark" });

/** The composer's side: what was inserted, and focus requests. */
let inserted: string[];
let focused: number;
let unregister: () => void;

beforeEach(() => {
  inserted = [];
  focused = 0;
  unregister = registerCiteTarget(A, {
    insert: (id) => inserted.push(id),
    insertTag: vi.fn(),
    focus: () => {
      focused++;
    },
  });
});

afterEach(() => {
  unregister();
  useCiteStore.setState({ editing: {}, comments: {}, texts: {}, flash: null });
  useComposeStore.setState({ drafts: {} });
});

const citations = (key: string) => Object.values(useComposeStore.getState().drafts[key]?.citations ?? {});

describe("the open comment, per thread", () => {
  it("opens, keeps what is typed, and closes on cancel without a chip", () => {
    openComment(A, fresh("the branch is pushed"), "");
    setCommentText(A, "Is it on main?");
    expect(useCiteStore.getState().texts[A]).toBe("Is it on main?");
    cancelComment(A);
    expect(getOpenComment(A)).toBeUndefined();
    expect(useCiteStore.getState().texts[A]).toBeUndefined();
    expect(citations(A)).toEqual([]);
    expect(inserted).toEqual([]);
  });

  it("Save makes the citation (trimmed comment) and inserts its chip; an empty comment is fine", () => {
    openComment(A, fresh("the branch is pushed"), "");
    setCommentText(A, "  Is it on main?\n");
    saveComment(A);
    expect(getOpenComment(A)).toBeUndefined();
    expect(citations(A)).toMatchObject([{ text: "the branch is pushed", comment: "Is it on main?" }]);
    expect(inserted).toEqual([citations(A)[0]?.id]);

    openComment(A, fresh("412 tests"), "");
    saveComment(A);
    expect(citations(A)).toHaveLength(2);
    expect(inserted).toHaveLength(2);
  });

  it("an edit's Save stores the comment as typed, emptied too, and goes back to the prompt", () => {
    const c = chip("c1", "the branch is pushed", "old");
    putCitation(A, c);
    useCiteStore.setState({ editing: { [A]: "c1" } });
    openComment(A, editOf(c), "old");
    setCommentText(A, "");
    saveComment(A);
    expect(findCitation(A, "c1")?.comment).toBe("");
    expect(getEditing(A)).toBeUndefined();
    expect(focused).toBe(1);
    expect(inserted).toEqual([]);
  });

  it("two threads each keep their own, and closing one leaves the other", () => {
    openComment(A, fresh("one"), "");
    openComment(B, fresh("two"), "");
    setCommentText(A, "first");
    setCommentText(B, "second");
    cancelComment(A);
    expect(getOpenComment(A)).toBeUndefined();
    expect(getOpenComment(B)?.body.text).toBe("two");
    expect(useCiteStore.getState().texts[B]).toBe("second");
  });

  it("text for a thread with no open comment is not kept", () => {
    setCommentText(A, "stray");
    expect(useCiteStore.getState().texts[A]).toBeUndefined();
  });
});

describe("editChip: a chip clicked while a comment is open saves it first", () => {
  it("a new quote with a comment: its chip goes in, then the clicked chip's edit is asked for", () => {
    putCitation(A, chip("c1", "older quote"));
    openComment(A, fresh("the branch is pushed"), "");
    setCommentText(A, "Check it");
    editChip(A, "c1");
    expect(citations(A).map((c) => c.comment)).toEqual(["", "Check it"]);
    expect(inserted).toHaveLength(1);
    expect(getOpenComment(A)).toBeUndefined();
    expect(getEditing(A)).toBe("c1");
  });

  it("a new quote with nothing typed (whitespace only) is dropped: no chip", () => {
    putCitation(A, chip("c1", "older quote"));
    openComment(A, fresh("the branch is pushed"), "");
    setCommentText(A, "   ");
    editChip(A, "c1");
    expect(citations(A)).toHaveLength(1);
    expect(inserted).toEqual([]);
    expect(getEditing(A)).toBe("c1");
  });

  it("another chip's edit: its comment is stored as typed, emptied too", () => {
    const one = chip("c1", "one", "first");
    putCitation(A, one);
    putCitation(A, chip("c2", "two"));
    useCiteStore.setState({ editing: { [A]: "c1" } });
    openComment(A, editOf(one), "first");
    setCommentText(A, "");
    editChip(A, "c2");
    expect(findCitation(A, "c1")?.comment).toBe("");
    expect(getEditing(A)).toBe("c2");
    expect(getOpenComment(A)).toBeUndefined();
  });

  it("the chip already being edited keeps its popover open with its text", () => {
    const one = chip("c1", "one", "first");
    putCitation(A, one);
    useCiteStore.setState({ editing: { [A]: "c1" } });
    openComment(A, editOf(one), "first");
    setCommentText(A, "first, typed on");
    editChip(A, "c1");
    expect(getOpenComment(A)?.editId).toBe("c1");
    expect(useCiteStore.getState().texts[A]).toBe("first, typed on");
    expect(findCitation(A, "c1")?.comment).toBe("first");
  });

  it("another thread's open comment is left alone", () => {
    putCitation(A, chip("c1", "one"));
    openComment(B, fresh("two"), "");
    setCommentText(B, "kept");
    editChip(A, "c1");
    expect(getOpenComment(B)?.body.text).toBe("two");
    expect(useCiteStore.getState().texts[B]).toBe("kept");
    expect(getEditing(A)).toBe("c1");
  });
});

describe("a chip's edit whose chip went (the draft was sent)", () => {
  /** A chip of A with its comment open for editing, then the draft cleared as a send does. */
  function editThenClear(anchored: boolean): Citation {
    const c = chip("c1", "the branch is pushed", "old");
    putCitation(A, c);
    useCiteStore.setState({ editing: { [A]: "c1" } });
    openComment(A, anchored ? editOf(c) : { ...editOf(c), anchor: null }, "old");
    setCommentText(A, "new, typed");
    clearDraft(A);
    return c;
  }

  it("releaseEdit: a quote in the thread keeps the popover and its text as a new quote; Save then makes its chip", () => {
    editThenClear(true);
    releaseEdit(A);
    expect(getOpenComment(A)).toMatchObject({ editId: null, tint: "cf-cite-held", body: { text: "the branch is pushed" } });
    expect(useCiteStore.getState().texts[A]).toBe("new, typed");
    expect(getEditing(A)).toBeUndefined();
    saveComment(A);
    expect(citations(A)).toMatchObject([{ text: "the branch is pushed", comment: "new, typed" }]);
    expect(citations(A)[0]?.id).not.toBe("c1");
    expect(inserted).toEqual([citations(A)[0]?.id]);
  });

  it("releaseEdit: an edit hung over the chip (its quote not in the thread) closes", () => {
    editThenClear(false);
    releaseEdit(A);
    expect(getOpenComment(A)).toBeUndefined();
    expect(useCiteStore.getState().texts[A]).toBeUndefined();
    expect(getEditing(A)).toBeUndefined();
  });

  it.each([
    ["an edit only asked for (its quote still being found) ends", () => {
        useCiteStore.setState({ editing: { [A]: "c1" } });
      },
      undefined,
    ],
    ["a new quote's comment is left as it is", () => {
        openComment(A, fresh("one"), "typed");
      },
      null,
    ],
    ["nothing open: nothing", () => undefined, undefined],
  ])("releaseEdit: %s", (_what, arrange, editId) => {
    arrange();
    releaseEdit(A);
    expect(getEditing(A)).toBeUndefined();
    expect(getOpenComment(A)?.editId).toBe(editId);
  });

  it.each([
    ["what was typed becomes a new chip of the same quote", "new, typed", 1],
    ["nothing typed: no chip", "  ", 0],
  ])("Save on an edit whose chip is gone (no release): %s", (_what, typed, chips) => {
    editThenClear(true);
    setCommentText(A, typed);
    saveComment(A);
    expect(getOpenComment(A)).toBeUndefined();
    expect(getEditing(A)).toBeUndefined();
    expect(citations(A)).toHaveLength(chips);
    expect(inserted).toHaveLength(chips);
    if (chips) expect(citations(A)[0]).toMatchObject({ text: "the branch is pushed", comment: "new, typed" });
  });
});
