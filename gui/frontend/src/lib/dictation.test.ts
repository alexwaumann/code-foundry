import { describe, expect, it } from "vitest";
import { barHeight, decayLevels, easeLevels, isTextField, LEVEL_BARS, LEVEL_EASE_MS, LEVEL_HALF_LIFE_MS, levelOf, phraseAtCaret, phraseOnOneLine, pushLevel } from "./dictation";

describe("phraseAtCaret", () => {
  it.each([
    { name: "empty prompt", before: "", after: "", text: "Hello there.", want: "Hello there." },
    { name: "after a word", before: "first.", after: "", text: "Then this.", want: " Then this." },
    { name: "after a space", before: "first. ", after: "", text: "Then this.", want: "Then this." },
    { name: "after a newline-free tab", before: "a\t", after: "", text: "b", want: "b" },
    { name: "trims the engine's spaces", before: "x", after: "", text: "  then  ", want: " then" },
    { name: "keeps capitalisation", before: "and", after: "", text: "Lower stays Upper", want: " Lower stays Upper" },
    { name: "a word straight after", before: "one", after: "two", text: "mid", want: " mid " },
    { name: "punctuation after", before: "one", after: ".", text: "mid", want: " mid" },
    { name: "space after", before: "one", after: " two", text: "mid", want: " mid" },
    { name: "blank phrase", before: "x", after: "", text: "   ", want: "" },
    // What the spoken commands leave, as joinPhrases treats it in gui/paste.go.
    { name: "a line break alone", before: "One.", after: "", text: "\n", want: "\n" },
    { name: "a paragraph alone", before: "One.", after: "", text: "\n\n", want: "\n\n" },
    { name: "a break ending a phrase", before: "", after: "next", text: " One\n ", want: "One\n" },
    { name: "a break starting a phrase", before: "One", after: "", text: "\ntwo", want: "\ntwo" },
    { name: "a symbol alone", before: "Done", after: "", text: ",", want: "," },
    { name: "after an opening bracket", before: "Call (", after: "", text: "me", want: "me" },
    { name: "inside a quote just opened", before: 'He said "', after: "", text: "hello", want: "hello" },
    { name: "closing a quote", before: 'He said "hello', after: "", text: '" and left', want: '" and left' },
    { name: "after a closed quote", before: '"yes"', after: "", text: "then", want: " then" },
    { name: "a second quote opens after a space", before: '"yes"', after: "", text: '"no"', want: ' "no"' },
  ])("$name", ({ before, after, text, want }) => {
    expect(phraseAtCaret(text, before, after)).toBe(want);
  });
});

describe("phraseOnOneLine", () => {
  it.each([
    { text: "one two", want: "one two" },
    { text: "one\ntwo", want: "one two" },
    { text: "one\n\ntwo", want: "one two" },
    { text: "\n", want: " " },
  ])("$text", ({ text, want }) => {
    expect(phraseOnOneLine(text)).toBe(want);
  });
});

describe("level bars", () => {
  it("pushes a level in on the right and keeps seven bars", () => {
    let bars: number[] = [];
    for (let i = 0; i < 10; i++) bars = pushLevel(bars, 0.1);
    expect(bars).toHaveLength(LEVEL_BARS);
    bars = pushLevel(bars, 0);
    expect(bars.at(-1)).toBe(0);
    expect(bars[0]).toBeGreaterThan(0);
  });

  it("pads a short history with silence", () => {
    expect(pushLevel([], 0.25)).toEqual([0, 0, 0, 0, 0, 0, levelOf(0.25)]);
  });

  it.each([
    { rms: 0, want: 0 },
    { rms: Number.NaN, want: 0 },
    { rms: 0.003, want: 0 }, // a quiet room, below the -45 dBFS floor
    { rms: 0.0056, want: 0 },
    { rms: 0.009, want: 0.14 }, // a room's hum
    { rms: 0.02, want: 0.37 }, // quiet speech
    { rms: 0.05, want: 0.63 },
    { rms: 0.1, want: 0.83 }, // a near voice
    { rms: 0.178, want: 1 },
    { rms: 1, want: 1 },
  ])("maps rms $rms to $want on the dBFS scale", ({ rms, want }) => {
    expect(levelOf(rms)).toBeCloseTo(want, 2);
  });

  it("eases drawn bars toward their levels", () => {
    const [one] = easeLevels([0], [1], LEVEL_EASE_MS);
    expect(one).toBeCloseTo(1 - Math.exp(-1));
    expect(easeLevels([0.5], [0.2], 0)).toEqual([0.5]);
    expect(easeLevels([0.5], [0.2], LEVEL_EASE_MS * 20)).toEqual([0.2]);
    expect(easeLevels([], [0.3, 0], LEVEL_EASE_MS)[0]).toBeGreaterThan(0);
  });

  it("halves each half-life and drops to zero", () => {
    const [half] = decayLevels([0.8], LEVEL_HALF_LIFE_MS);
    expect(half).toBeCloseTo(0.4);
    expect(decayLevels([0.8], 0)).toEqual([0.8]);
    expect(decayLevels([0.8], LEVEL_HALF_LIFE_MS * 10)).toEqual([0]);
  });

  it("heights run 3 to 14 px", () => {
    expect(barHeight(0)).toBe(3);
    expect(barHeight(1)).toBe(14);
    expect(barHeight(2)).toBe(14);
    expect(barHeight(-1)).toBe(3);
  });
});

describe("isTextField", () => {
  const el = (html: string): Element => {
    const box = document.createElement("div");
    box.innerHTML = html;
    return box.firstElementChild as Element;
  };
  it.each([
    ["a textarea", "<textarea></textarea>", true],
    ["a text input", "<input>", true],
    ["a search input", '<input type="search">', true],
    ["an editable element", '<div contenteditable="true"></div>', true],
    ["a read-only textarea", "<textarea readonly></textarea>", false],
    ["a disabled input", "<input disabled>", false],
    ["a checkbox", '<input type="checkbox">', false],
    ["a button", "<button></button>", false],
    ["an element that is not editable", '<div contenteditable="false"></div>', false],
  ])("%s", (_name, html, want) => {
    expect(isTextField(el(html))).toBe(want);
  });

  it("not a terminal's hidden textarea, and not nothing", () => {
    const term = el('<div class="xterm"><textarea class="xterm-helper-textarea"></textarea></div>');
    expect(isTextField(term.querySelector("textarea"))).toBe(false);
    expect(isTextField(null)).toBe(false);
  });
});
