import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setWrap } from "@/stores/codeView";

// The library draws in a real browser (e2e/file-tabs.spec.ts); here only the options it is given.
vi.mock("@pierre/diffs/react", () => ({
  File: ({ options }: { options: { overflow: string } }) => <div data-testid="pierre-file" data-overflow={options.overflow} />,
  EditProvider: ({ children }: { children: unknown }) => children,
}));

const { CodeFile } = await import("./CodeFile");
const { WRAP_MAX_LINE } = await import("./longLines");

afterEach(() => {
  cleanup();
  setWrap(false);
});

const overflow = () => screen.getByTestId("pierre-file").dataset.overflow;

describe("CodeFile's wrap", () => {
  it("wraps when wrap is on and every line is short enough", () => {
    setWrap(true);
    render(<CodeFile name="a.ts" contents={"const a = 1;\n".repeat(50)} />);
    expect(overflow()).toBe("wrap");
  });

  it("scrolls a file with a line over WRAP_MAX_LINE, wrap on or not", () => {
    setWrap(true);
    render(<CodeFile name="min.js" contents={`${"x".repeat(WRAP_MAX_LINE + 1)}\n`} />);
    expect(overflow()).toBe("scroll");
  });

  it("scrolls when wrap is off", () => {
    render(<CodeFile name="a.ts" contents="const a = 1;\n" />);
    expect(overflow()).toBe("scroll");
  });
});
