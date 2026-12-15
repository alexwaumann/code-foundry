import { expect, it } from "vitest";
import { askAboutPageErrors, documentErrorOf, documentFailureOf, FAILURE_MAX, MUTED, type ErrorSource } from "./pageErrors";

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

const pkg = "cf-package://bundle/";
const inline = "cf-document://plugin/A-1/index.html:";
const html: ErrorSource = { entry: "ui/board.html", before: 915 };
it.each<[name: string, msg: { kind?: string; message?: unknown; where?: string }, source: ErrorSource, text: string]>([
  ["an error with its file and line", { message: "ReferenceError: totl", where: pkg + "ui/app.js:3:9" }, {}, "ReferenceError: totl (ui/app.js:3:9)"],
  ["a syntax error, which has no column", { message: "SyntaxError: no", where: pkg + "ui/app.js:3:0" }, {}, "SyntaxError: no (ui/app.js:3)"],
  ["one in an inline script", { message: "SyntaxError: no", where: inline + "918:0" }, html, "SyntaxError: no (ui/board.html:3)"],
  ["an inline script by the line of its file", { message: "ReferenceError: totl", where: inline + "918:13" }, html, "ReferenceError: totl (ui/board.html:3:13)"],
  ["the file's first line, whose column is not its own", { message: "x", where: inline + "916:4000" }, html, "x (ui/board.html:1)"],
  ["a script the page wrote into itself", { message: "x", where: inline + "3:11" }, html, "x (inline script)"],
  ["an inline script of a page without a file", { message: "x", where: inline + "918:13" }, {}, "x (inline script)"],
  ["a script that is not there", { kind: "load", message: pkg + "ui/gone.js" }, { missing: [pkg + "ui/gone.css", pkg + "ui/gone.js"] }, "ui/gone.js is not in the plugin"],
  ["an import that is not there", { kind: "load", message: pkg + "ui/app.js" }, { missing: [pkg + "ui/lib/rows.js"] }, "Could not load ui/app.js: ui/lib/rows.js is not in the plugin"],
  ["two of them", { kind: "load", message: pkg + "ui/app.js" }, { missing: [pkg + "ui/a.js", pkg + "ui/b.mjs", pkg + "ui/a.js"] }, "Could not load ui/app.js: ui/a.js, ui/b.mjs are not in the plugin"],
  ["a script that did not load for another reason", { kind: "load", message: pkg + "ui/app.js" }, {}, "Could not load ui/app.js or a script it imports"],
  ["a script from the network", { kind: "load", message: "https://cdn.test/lib.js" }, {}, "Could not load https://cdn.test/lib.js"],
  ["a dynamic import", { kind: "rejection", message: "TypeError: Importing a module script failed." }, { missing: [pkg + "ui/late.js"] }, "TypeError: Importing a module script failed. ui/late.js is not in the plugin"],
  ["an error WebKit hides", { message: "Script error.", where: "" }, html, MUTED],
  ["markup, escapes and line breaks as plain text on one line", { message: "Error: <b>x</b> \u001b[31mred\n\u202eno" }, {}, "Error: <b>x</b> [31mred no"],
  ["nothing but a place", { message: " \n", where: pkg + "ui/app.js:3:9" }, {}, "An error without a message (ui/app.js:3:9)"],
  ["nothing", { message: "" }, {}, ""],
  ["no text at all", { message: { toString: 1 } }, {}, ""],
])("says why a page failed: %s", (_name, msg, source, text) => {
  expect(documentFailureOf({ type: "cf:view:failed", kind: "error", where: "", ...msg }, source)).toBe(text);
});

it("keeps the place behind a message that is too long", () => {
  const text = documentFailureOf({ message: "Error: " + "long ".repeat(400), where: pkg + "ui/app.js:3:9" });
  expect(text.length).toBeLessThan(FAILURE_MAX + 30);
  expect(text).toMatch(/lon… \(ui\/app\.js:3:9\)$/);
});
