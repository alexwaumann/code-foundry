// @vitest-environment node
import { expect, it } from "vitest";
import { pageWarnings } from "./pageChecks";

// The daemon's own checks are tested in Go (internal/command commands_view_inline_test.go and
// commands_view_inline_actions_internal_test.go): these are the same cases.
const bridged = '<link rel="stylesheet" href="/cf/theme.css"><script src="/cf/v1/bridge.js"></script>';
const self = "<!-- cf:artifact v1 -->";

it("gives a self-contained page no advice about /cf/", () => {
  expect(pageWarnings(`${self}<p style="color: var(--cf-text)" class="min-h-[420px]"></p><link rel="stylesheet" href="cf-sdk://v1/ui.css">
    <script type="module">import { createRoot } from "react-dom/client"; import { Button } from "@cf/ui"; cfView.watch("thread.list", {}, draw)</script>`)).toEqual([]);
  expect(pageWarnings(`${self}<p>hi</p>`)).toEqual([]);
  expect(pageWarnings(`${self}<script>cf.run("thread.list")</script>`)).toEqual([expect.stringContaining("which a self-contained page does not have")]);
  expect(pageWarnings(`${self}<script type="text/tsx">import { Button } from "@cf/ui"</script>`)).toEqual([expect.stringContaining("do not run"), expect.stringContaining("cf-sdk://v1/ui.css")]);
});

it.each([
  ['cf.invoke("thread.send", {id, text})', 'cf.invoke("thread.send") (no such action; a verb goes through cf.run)'],
  ['cf.invoke("thread.open", {id: t.id, focus: true})', 'cf.invoke("thread.open") (does not take focus; it takes id)'],
  ['cf.invoke("pr.get", {repo, number})', 'cf.invoke("pr.get") (a read: use cf.read or cf.watch)'],
])("names a call that always fails: %s", (code, said) => {
  expect(pageWarnings(`${bridged}<script>${code}</script>`)).toEqual([expect.stringContaining(`always fails: ${said}. `)]);
});

it("lets a call be that is right, or is not written out", () => {
  expect(pageWarnings(`${bridged}<script>cf.invoke("composer.stage", {text: f({focus: 1}, "a, b: c"), /* who: */ thread: cf.thread.id, ...more});
    cf.invoke("thread." + verb, {focus: 1}); cf.invoke("thread.open", args); view.invoke("save", {name})</script>`)).toEqual([]);
});
