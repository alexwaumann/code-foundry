// @vitest-environment node
import { expect, it } from "vitest";
import { otherContract, pageWarnings, refusedSelfContained } from "./pageChecks";

// The daemon's own checks are tested in Go (internal/command commands_artifact_attach_test.go and
// commands_page_static_actions_internal_test.go): these are the same cases.
const bridged = '<link rel="stylesheet" href="/cf/v1/theme.css"><script src="/cf/v1/bridge.js"></script>';
const self = "<!-- cf:artifact v1 -->";

it("gives a self-contained page no advice about /cf/", () => {
  expect(pageWarnings(`${self}<p style="color: var(--cf-text)" class="min-h-[420px]"></p><link rel="stylesheet" href="cf-sdk://v1/ui.css">
    <script type="module">import { createRoot } from "react-dom/client"; import { Button } from "@cf/ui"; cfView.watch("thread.list", {}, draw)</script>`)).toEqual([]);
  expect(pageWarnings(`${self}<p>hi</p>`)).toEqual([]);
  expect(pageWarnings(`${self}<script>cf.run("thread.list")</script>`)).toEqual([expect.stringContaining("which a self-contained page does not have")]);
  expect(pageWarnings(`${self}<script type="text/tsx">import { Button } from "@cf/ui"</script>`)).toEqual([expect.stringContaining("do not run"), expect.stringContaining("cf-sdk://v1/ui.css")]);
});

it.each([
  ['cf.invoke("thread.wait", {thread})', 'cf.invoke("thread.wait") (no such action)'],
  ['cf.invoke("plugin.notes.add", {text})', 'cf.invoke("plugin.notes.add") (no such action; a plugin\'s command goes through cf.run)'],
  ['cf.run("thread.wait", {thread})', 'cf.run("thread.wait") (cf.run runs a plugin\'s own commands alone, plugin.<name>.<command>)'],
  ['cf.invoke("thread.open", {thread: t.id, pane: "p-1"})', 'cf.invoke("thread.open") (does not take pane; it takes thread, item, focus)'],
  ['cf.run("thread.archive", {id})', 'cf.run("thread.archive") (an action: use cf.invoke, with its arguments in camelCase)'],
  ['cf.run("thread.list")', 'cf.run("thread.list") (a read: use cf.read or cf.watch)'],
  ['cf.invoke("pr.get", {repo, number})', 'cf.invoke("pr.get") (a read: use cf.read or cf.watch)'],
])("names a call that always fails: %s", (code, said) => {
  expect(pageWarnings(`${bridged}<script>${code}</script>`)).toEqual([expect.stringContaining(`always fails: ${said}. `)]);
});

it("lets a call be that is right, or is not written out", () => {
  expect(pageWarnings(`${bridged}<script>cf.invoke("composer.stage", {text: f({focus: 1}, "a, b: c"), /* who: */ thread: cf.thread.id, ...more});
    cf.invoke("thread." + verb, {focus: 1}); cf.invoke("thread.open", args); view.invoke("save", {name})</script>`)).toEqual([]);
});

it("takes the addresses from before there was a version, and names them", () => {
  const old = '<link rel="stylesheet" href="/cf/theme.css"><link rel="stylesheet" href="/cf/ui.css"><script src="/cf/v1/bridge.js"></script><script src="/cf/jsx.js"></script>';
  expect(pageWarnings(`${old}<script type="text/tsx">import { Button } from "@cf/ui"; b = <i className="line-through" /></script>`)).toEqual([
    expect.stringContaining("before there was a version in them: /cf/jsx.js, /cf/theme.css, /cf/ui.css. They keep working"),
    expect.stringContaining("does not have, so they do nothing: line-through"),
  ]);
  expect(pageWarnings(`${old}<script src="/cf/tailwind.js"></script><p class="min-h-[420px] line-through">`)).toEqual([expect.stringContaining("/cf/tailwind.js, /cf/theme.css")]);
});

it("refuses a self-contained page only where it is new", () => {
  expect(refusedSelfContained("/wt/a.html", `${self}<p>`, false)).toMatch(/^\/wt\/a\.html starts with <!-- cf:artifact -->: Code Foundry takes no new/);
  expect(refusedSelfContained("/wt/a.html", `${self}<p>`, true)).toBe("");
  expect(refusedSelfContained("/wt/a.html", "<p>", false)).toBe("");
  const said = (takes: boolean) => otherContract("<!-- cf:artifact --><p>", takes).map((p) => p.code);
  expect(said(true)).toEqual(["outdated"]);
  expect(said(false)).toEqual(["unsupported"]);
});
