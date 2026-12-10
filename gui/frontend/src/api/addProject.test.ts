import { describe, expect, it } from "vitest";
import { appendProgress, type CloneProgressView } from "./addProject";

describe("appendProgress", () => {
  const line = (text: string, transient = false): CloneProgressView => ({ line: text, transient });
  const cases: { name: string; start: CloneProgressView[]; add: CloneProgressView; want: string[] }[] = [
    { name: "appends a final line", start: [line("a")], add: line("b"), want: ["a", "b"] },
    { name: "a transient line is replaced by the next", start: [line("a"), line("1%", true)], add: line("50%", true), want: ["a", "50%"] },
    { name: "and by the final one", start: [line("a"), line("50%", true)], add: line("100%, done."), want: ["a", "100%, done."] },
    { name: "a transient line after a final one is appended", start: [line("a")], add: line("1%", true), want: ["a", "1%"] },
  ];
  it.each(cases)("$name", ({ start, add, want }) => {
    expect(appendProgress(start, add).map((l) => l.line)).toEqual(want);
  });
  it("keeps the last max lines", () => {
    let lines: CloneProgressView[] = [];
    for (let i = 0; i < 10; i++) lines = appendProgress(lines, line(String(i)), 4);
    expect(lines.map((l) => l.line)).toEqual(["6", "7", "8", "9"]);
  });
});
