import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { CitationBody } from "@/lib/citation";
import { CiteChip } from "./CiteChip";

const cite = (comment: string): CitationBody => ({
  threadId: "s1",
  itemId: "s1-i4",
  text: "the branch is pushed to the remote",
  comment,
  start: 0,
  end: 34,
  prefix: "",
  suffix: "",
});

describe("CiteChip", () => {
  afterEach(cleanup);

  it.each([
    ["a comment: the chip shows it, the label names the quote and the comment", "Is it on main?", "Is it on main?", "Quote: the branch is pushed to the remote. Comment: Is it on main?"],
    ["no comment: the quote's first words", "", "the branch is pushed…", "Quote: the branch is pushed to the remote"],
  ])("%s", (_name, comment, text, label) => {
    render(<CiteChip cite={cite(comment)} />);
    const chip = screen.getByTestId("thread-tag");
    expect(chip.textContent).toBe(text);
    expect(chip.getAttribute("aria-label")).toBe(label);
  });
});
