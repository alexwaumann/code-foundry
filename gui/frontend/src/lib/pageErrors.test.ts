import { expect, it } from "vitest";
import { askAboutPageErrors, documentErrorOf } from "./pageErrors";

it("lists an uncaught failure a page survived by what happened and where", () => {
  const msg = { type: "cf:view:error", kind: "rejection", message: "TypeError: Load failed", where: "cf-package://bundle/ui/app.js:3:9" };
  expect(documentErrorOf(msg)).toMatchObject({ call: "Unhandled rejection", code: "failed", message: "TypeError: Load failed (ui/app.js:3:9)" });
  expect(documentErrorOf({ ...msg, kind: "error", where: "cf-document://plugin/A-1/index.html:900:3" })).toMatchObject({ call: "Uncaught error", message: "TypeError: Load failed (inline script)" });
  expect(documentErrorOf({ ...msg, where: "" })?.message).toBe("TypeError: Load failed");
  expect(documentErrorOf({ ...msg, message: 3 })).toBeNull();
  expect(documentErrorOf({ ...msg, type: "cf:view:failed" })).toBeNull();
  expect(askAboutPageErrors("a.html", [{ call: "Uncaught error", code: "failed", message: "x", atMs: 0, count: 2 }]))
    .toBe("The page a.html got this error. Please fix the page:\n- Uncaught error: failed: x (2 times)");
});
