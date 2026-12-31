import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Input } from "./input";

// The Mac's corrections take the first Escape from a field that shows one (input.tsx).
describe("Input", () => {
  it("checks no spelling in a one-line field, unless it asks to", () => {
    render(<><Input aria-label="Name" /><Input aria-label="Title" spellCheck /></>);
    const name = screen.getByRole("textbox", { name: "Name" });
    expect([name.getAttribute("spellcheck"), name.getAttribute("autocorrect")]).toEqual(["false", "off"]);
    const title = screen.getByRole("textbox", { name: "Title" });
    expect([title.getAttribute("spellcheck"), title.getAttribute("autocorrect")]).toEqual(["true", null]);
  });
});
