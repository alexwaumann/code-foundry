import { describe, expect, it } from "vitest";
import { dictationCorrections, editBetween, editDictated, keepDictated, keptDictated, landDictated, type DictatedText } from "./dictatedText";

/** A text field: what is typed over a word, and what dictation says at a place in it. */
class Field {
  text = "";
  dictated: readonly DictatedText[] = [];

  private range(at: string): [number, number] {
    if (at === "") return [this.text.length, this.text.length];
    const from = this.text.indexOf(at);
    if (from < 0) throw new Error(`no ${at} in ${this.text}`);
    return [from, from + at.length];
  }

  /** Dictates over `at` (default: at the end). */
  say(said: string, at = ""): this {
    const [from, to] = this.range(at);
    this.dictated = landDictated(this.dictated, { from, to, size: said.length }, said);
    this.text = this.text.slice(0, from) + said + this.text.slice(to);
    return this;
  }

  /** Types over `at` (default: at the end). */
  type(typed: string, at = "", foreign = false): this {
    const [from, to] = this.range(at);
    this.dictated = editDictated(this.dictated, { from, to, size: typed.length }, foreign);
    this.text = this.text.slice(0, from) + typed + this.text.slice(to);
    return this;
  }

  put(typed: string): this {
    return this.type(typed, "", true);
  }

  corrections(): string[] {
    return dictationCorrections(this.dictated, (a, b) => this.text.slice(a, b)).map((c) => `${c.written} > ${c.edited}`);
  }
}

const field = () => new Field();

describe("what became of the dictated texts", () => {
  it.each<[string, Field, string[]]>([
    ["nothing changed", field().type("Hi. ").say("Ask Kovalchik."), []],
    ["a word typed over", field().say("Ask Kovalchik now.").type("Kowalczyk", "Kovalchik"), ["Ask Kovalchik now. > Ask Kowalczyk now."]],
    ["the last word deleted, then typed", field().say("Ask Kovalchik").type("", "Kovalchik").type("Kowalczyk"), ["Ask Kovalchik > Ask Kowalczyk"]],
    ["all of it deleted, then typed", field().type("Hi ").say("Kovalchik").type("", "Kovalchik").type("Kowalczyk"), ["Kovalchik > Kowalczyk"]],
    ["all of it deleted", field().say("Kovalchik").type("", "Kovalchik"), []],
    ["changed and changed back", field().say("Ask Dan.").type("Don", "Dan").type("Dan", "Don"), []],
    ["typed around it", field().type("I said: ").say("Ask Dan.").type("You said: ", "I said: "), []],
    ["replaced with what is beside it", field().type("Please ").say("ask Kovalchik now.").type("tell Kowalczyk", "Please ask Kovalchik"), ["ask Kovalchik now. >  now."]],
    ["replaced with more than it", field().type("a ").say("b").type(" c").type("x", "a b c"), []],
    ["several phrases are one text", field().say("Ask Koval").say(" chick now.").type("Kowalczyk", "Koval chick"), ["Ask Koval chick now. > Ask Kowalczyk now."]],
    ["two dictations with typing between", field().say("Ask Dan.").type(" Then ").say("tell Joan.").type("Don", "Dan").type("John", "Joan"), ["Ask Dan.tell Joan. > Ask Don. Then tell John."]],
    ["a phrase before another", field().type("Hi ").say("two").say("one ", "").type(" end"), ["twoone  > twoone  end"]],
    ["said again over the word", field().say("Ask Kovalchik now.").say("Kowalczyk", "Kovalchik"), ["Ask Kovalchik now. > Ask \uFFFC now."]],
    ["said again over all of it", field().say("Ask Kovalchik.").say("Ask Kowalczyk.", "Ask Kovalchik."), []],
    ["a path put into it", field().say("Open it now.").type("a/b.go", "it", true), ["Open it now. > Open \uFFFC now."]],
    ["a path put after it", field().say("Open it.").put(" a/b.go"), ["Open it. > Open it.\uFFFC"]],
    ["a path that was put into it and deleted", field().say("Open it now.").type("a/b.go", "it", true).type("this", "a/b.go"), ["Open it now. > Open this now."]],
  ])("%s", (_name, f, want) => {
    expect(f.corrections()).toEqual(want);
  });

  it("a phrase said right before another is a text of its own", () => {
    const f = field().say("two");
    f.dictated = landDictated(f.dictated, { from: 0, to: 0, size: 4 }, "one ");
    f.text = "one two";
    expect(f.dictated.map((d) => f.text.slice(d.from, d.to))).toEqual(["two", "one "]);
  });

  it("a long dictation is several texts", () => {
    const f = field().say("a".repeat(1_500)).say("b".repeat(1_500));
    expect(f.dictated.map((d) => d.said.length)).toEqual([1_500, 1_500]);
  });
});

it.each([
  ["abc", "abXc", { from: 2, to: 2, size: 1 }],
  ["aaa", "aa", { from: 2, to: 3, size: 0 }],
  ["one two", "one 2", { from: 4, to: 7, size: 1 }],
  ["", "x", { from: 0, to: 0, size: 1 }],
])("the edit from %j to %j", (a, b, want) => {
  expect(editBetween(a, b)).toEqual(want);
});

it("a draft's dictated texts come back once, and only with its text", () => {
  const { dictated } = field().say("Ask Dan.");
  keepDictated("d1", "Ask Dan.", dictated);
  expect(keptDictated("d1", "Ask Dan.")).toEqual(dictated);
  expect(keptDictated("d1", "Ask Dan.")).toEqual([]);
  keepDictated("d1", "Ask Dan.", dictated);
  expect(keptDictated("d1", "Something else")).toEqual([]);
});
