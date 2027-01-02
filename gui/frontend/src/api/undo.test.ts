import { describe, expect, it } from "vitest";
import { undoOf } from "./undo";

describe("an answer's undo", () => {
  it("reads the envelope", () => {
    expect(undoOf(JSON.stringify({ undoId: "u-000000000001", class: "exact", action: "Undo", label: "Renamed “Shop” to “Store”", expiresAt: "2027-01-02T10:10:00Z" })))
      .toEqual({ id: "u-000000000001", label: "Renamed “Shop” to “Store”", action: "Undo", expiresAtMs: Date.parse("2027-01-02T10:10:00Z") });
  });

  it("keeps what it does not put back, and words the button Undo where none is given", () => {
    expect(undoOf(JSON.stringify({ undoId: "u-1", class: "compensating", label: "Stopped the turn", loses: "the turn's work" })))
      .toEqual({ id: "u-1", label: "Stopped the turn", action: "Undo", loses: "the turn's work" });
  });

  it("is none for no undo, or one it cannot read", () => {
    expect(undoOf("")).toBeUndefined();
    expect(undoOf("{")).toBeUndefined();
    expect(undoOf("null")).toBeUndefined();
    expect(undoOf(JSON.stringify({ label: "no id" }))).toBeUndefined();
  });
});
