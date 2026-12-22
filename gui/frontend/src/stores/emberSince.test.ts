import { renderHook, act } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { clearEmberSince, dismissEmberSince, endEmberSince, setEmberSince, useEmberSince } from "./emberSince";

const line = { after: "e1", at: 1, work: "1 finished" };

describe("the New since line's store", () => {
  it("a send hides the line for the rest of the visit, even when the setting changes its words; leaving starts afresh", () => {
    const { result } = renderHook(() => useEmberSince("s"));
    act(() => { setEmberSince("s", line); });
    expect(result.current).toEqual(line);
    act(() => { clearEmberSince("s"); });
    expect(result.current).toBeUndefined();
    act(() => { setEmberSince("s", line); dismissEmberSince("s"); });
    expect(result.current).toBeUndefined();
    act(() => { setEmberSince("s", { ...line, work: "1 blocked" }); clearEmberSince("s"); });
    expect(result.current).toBeUndefined();
    act(() => { endEmberSince("s"); setEmberSince("s", line); });
    expect(result.current).toEqual(line);
    act(() => { endEmberSince("s"); });
  });
});
