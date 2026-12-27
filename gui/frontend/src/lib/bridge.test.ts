import { describe, expect, it } from "vitest";
import type { ArgSpecView } from "@/api/command";
import { BRIDGE_LIMITS, declinedRun, fillPageArgs, frameNonce, nonceMatches, parsePageMessage, readyMessage, resultJson, runResult, withNonce, type PageMessage } from "./bridge";

describe("parsePageMessage", () => {
  const cases: { name: string; data: unknown; want: PageMessage | null }[] = [
    { name: "a run", data: { cf: 1, type: "cf:run", id: "r1", verb: "thread.list", args: { archived: "only" } }, want: { kind: "run", id: "r1", verb: "thread.list", args: { archived: "only" } } },
    { name: "a run without args", data: { cf: 1, type: "cf:run", id: 7, verb: " notification.post " }, want: { kind: "run", id: 7, verb: "notification.post", args: {} } },
    { name: "a run that says yes", data: { cf: 1, type: "cf:run", id: 7, verb: "pr.merge", yes: true }, want: { kind: "run", id: 7, verb: "pr.merge", args: {}, yes: true } },
    { name: "a run whose yes is not true", data: { cf: 1, type: "cf:run", id: 7, verb: "pr.merge", yes: "true" }, want: { kind: "run", id: 7, verb: "pr.merge", args: {} } },
    { name: "a run whose arg is not a string", data: { cf: 1, type: "cf:run", id: "r", verb: "x", args: { n: 5 } }, want: { kind: "bad", id: "r", call: "x", message: "cf:run arg n must be a string" } },
    { name: "a run whose args are an array", data: { cf: 1, type: "cf:run", id: "r", verb: "x", args: ["a"] }, want: { kind: "bad", id: "r", call: "x", message: "cf:run args must be an object of strings" } },
    { name: "a run without a verb", data: { cf: 1, type: "cf:run", id: "r", verb: "" }, want: { kind: "bad", id: "r", call: "cf.run", message: "cf:run needs a verb" } },
    { name: "an action", data: { cf: 1, type: "cf:invoke", id: "i", name: "pr.close", args: { number: 7 } }, want: { kind: "invoke", id: "i", name: "pr.close", args: { number: 7 } } },
    { name: "an action that says yes", data: { cf: 1, type: "cf:invoke", id: "i", name: "pr.close", yes: true }, want: { kind: "invoke", id: "i", name: "pr.close", args: {}, yes: true } },
    { name: "an action without a name", data: { cf: 1, type: "cf:invoke", id: "i" }, want: { kind: "bad", id: "i", call: "cf.invoke", message: "cf:invoke needs a name" } },
    { name: "an action whose args are a list", data: { cf: 1, type: "cf:invoke", id: "i", name: "pr.close", args: [1] }, want: { kind: "bad", id: "i", call: "cf.invoke", message: "cf:invoke args must be an object" } },
    { name: "an action with a file's text, past the size cap of a run", data: { cf: 1, type: "cf:invoke", id: "i", name: "file.write", args: { text: "y".repeat(BRIDGE_LIMITS.messageChars) } }, want: { kind: "invoke", id: "i", name: "file.write", args: { text: "y".repeat(BRIDGE_LIMITS.messageChars) } } },
    { name: "an action past what a call carries, which is told", data: { cf: 1, type: "cf:invoke", id: "i", name: "pr.comment", args: { body: "y".repeat(BRIDGE_LIMITS.invokeArgsChars) } }, want: { kind: "bad", id: "i", call: "cf.invoke", message: "cf:invoke args are too large" } },
    { name: "an action with a file's text, past what other calls carry", data: { cf: 1, type: "cf:invoke", id: "i", name: "file.write", args: { text: "y".repeat(BRIDGE_LIMITS.invokeArgsChars) } }, want: { kind: "invoke", id: "i", name: "file.write", args: { text: "y".repeat(BRIDGE_LIMITS.invokeArgsChars) } } },
    { name: "an action with a file's text, past what it carries", data: { cf: 1, type: "cf:invoke", id: "i", name: "file.edit", args: { text: "y".repeat(6 * 1024 * 1024 + 8 * 1024) } }, want: { kind: "bad", id: "i", call: "cf.invoke", message: "cf:invoke args are too large" } },
    { name: "a look at what is gone", data: { cf: 1, type: "cf:gone", member: "on" }, want: { kind: "gone" } },
    { name: "a call the script refused", data: { cf: 1, type: "cf:refused", call: "cf.read", code: "invalid", message: "no" }, want: { kind: "refused" } },
    { name: "a hello", data: { cf: 1, type: "cf:hello", contract: 1 }, want: { kind: "hello", contract: 1 } },
    { name: "a hello of a page from before", data: { cf: 1, type: "cf:hello" }, want: { kind: "hello" } },
    { name: "a bye", data: { cf: 1, type: "cf:bye", nonce: "n" }, want: { kind: "bye" } },
    { name: "a run at the size cap", data: { cf: 1, type: "cf:run", id: "r", verb: "x", args: { b: "y".repeat(BRIDGE_LIMITS.messageChars - 12) } }, want: { kind: "run", id: "r", verb: "x", args: { b: "y".repeat(BRIDGE_LIMITS.messageChars - 12) } } },
    { name: "a run past the size cap is ignored", data: { cf: 1, type: "cf:run", id: "r", verb: "x", args: { b: "y".repeat(BRIDGE_LIMITS.messageChars) } }, want: null },
    { name: "a store past the size cap is ignored", data: { cf: 1, type: "cf:store", id: "w", key: "k", value: "y".repeat(BRIDGE_LIMITS.messageChars) }, want: null },
    { name: "a store", data: { cf: 1, type: "cf:store", id: "w1", key: "todo:items", value: "[1,2]" }, want: { kind: "store", id: "w1", key: "todo:items", value: "[1,2]" } },
    { name: "a removal", data: { cf: 1, type: "cf:store", id: "w1", key: "k", value: null }, want: { kind: "store", id: "w1", key: "k", value: null } },
    { name: "a store without a key", data: { cf: 1, type: "cf:store", id: "w1", value: "1" }, want: { kind: "bad", id: "w1", call: "cf.storage", message: "cf:store needs a key" } },
    { name: "a store of a value that is not text", data: { cf: 1, type: "cf:store", id: "w1", key: "k", value: 1 }, want: { kind: "bad", id: "w1", call: "cf.storage", message: "cf:store value must be JSON text or null" } },
    { name: "a cancel", data: { cf: 1, type: "cf:cancel", id: "r1" }, want: { kind: "cancel", id: "r1" } },
    {
      name: "a fetch",
      data: { cf: 1, type: "cf:fetch", id: "f1", url: "https://a.example/x", method: "POST", headers: { Authorization: "t" }, body: "{}", timeout: 5000 },
      want: { kind: "fetch", id: "f1", url: "https://a.example/x", method: "POST", headers: { Authorization: "t" }, body: "{}", timeout: 5000 },
    },
    { name: "a bare fetch: GET, 30 s", data: { cf: 1, type: "cf:fetch", id: "f1", url: "https://a.example/" }, want: { kind: "fetch", id: "f1", url: "https://a.example/", method: "GET", headers: {}, body: "", timeout: 30000 } },
    { name: "a fetch's timeout is cut to 120 s", data: { cf: 1, type: "cf:fetch", id: "f1", url: "u", timeout: 1e9 }, want: { kind: "fetch", id: "f1", url: "u", method: "GET", headers: {}, body: "", timeout: 120000 } },
    { name: "a fetch without a url", data: { cf: 1, type: "cf:fetch", id: "f1" }, want: { kind: "bad", id: "f1", call: "cf.fetch", message: "cf:fetch needs a url" } },
    { name: "a fetch whose header is not a string", data: { cf: 1, type: "cf:fetch", id: "f1", url: "u", headers: { n: 1 } }, want: { kind: "bad", id: "f1", call: "cf.fetch", message: "cf:fetch header n must be a string" } },
    { name: "a fetch whose body is not text", data: { cf: 1, type: "cf:fetch", id: "f1", url: "u", body: { a: 1 } }, want: { kind: "bad", id: "f1", call: "cf.fetch", message: "cf:fetch body must be a string" } },
    { name: "a fetch with a 1 MiB body is heard", data: { cf: 1, type: "cf:fetch", id: "f1", url: "u", method: "PUT", body: "y".repeat(1 << 20) }, want: { kind: "fetch", id: "f1", url: "u", method: "PUT", headers: {}, body: "y".repeat(1 << 20), timeout: 30000 } },
    { name: "a fetch past its cap is ignored", data: { cf: 1, type: "cf:fetch", id: "f1", url: "u", body: "y".repeat(BRIDGE_LIMITS.fetchChars) }, want: null },
    { name: "no cf marker", data: { type: "cf:run", id: "r", verb: "x" }, want: null },
    { name: "another version", data: { cf: 2, type: "cf:run", id: "r", verb: "x" }, want: null },
    { name: "no id", data: { cf: 1, type: "cf:run", verb: "x" }, want: null },
    { name: "an empty id", data: { cf: 1, type: "cf:run", id: "", verb: "x" }, want: null },
    { name: "cf:resize is not the bridge's", data: { cf: 1, type: "cf:resize", height: 10 }, want: null },
    { name: "not an object", data: "cf:run", want: null },
    { name: "null", data: null, want: null },
  ];
  for (const c of cases) {
    it(c.name, () => {
      expect(parsePageMessage(c.data)).toEqual(c.want);
    });
  }
});

describe("the frame's nonce", () => {
  it("is 128 random bits in hex, new each time", () => {
    const a = frameNonce();
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(frameNonce()).not.toBe(a);
  });

  it.each([
    ["a URL without a query", "http://h/preview/g/a.html", "http://h/preview/g/a.html?cf-nonce=n1"],
    ["after the URL's own parameters", "http://h/preview/g/a.html?cf-page=1", "http://h/preview/g/a.html?cf-page=1&cf-nonce=n1"],
    ["a URL with a fragment, which stays the page's", "http://h/preview/g/a.html#/about", "http://h/preview/g/a.html?cf-nonce=n1#/about"],
    ["a URL that does not parse", "preview/g/a.html?x=1#top", "preview/g/a.html?x=1&cf-nonce=n1#top"],
  ])("goes in the query of %s, never the fragment", (_name, url, want) => {
    expect(withNonce(url, "n1")).toBe(want);
  });

  it.each([
    ["the frame's", { type: "cf:run", nonce: "n1" }, false, true],
    ["another frame's", { type: "cf:run", nonce: "n2" }, false, false],
    ["none", { type: "cf:run" }, false, false],
    ["none, where it is optional", { type: "cf:resize" }, true, true],
    ["another frame's, where it is optional", { type: "cf:resize", nonce: "n2" }, true, false],
    ["a number", { type: "cf:run", nonce: 1 }, false, false],
    ["not an object", "cf:run", true, false],
  ])("matches a message carrying %s", (_name, data, optional, want) => {
    expect(nonceMatches(data, "n1", optional)).toBe(want);
  });
});

describe("fillPageArgs", () => {
  const spec = (name: string, more: Partial<ArgSpecView> = {}): ArgSpecView => ({ name, type: "string", required: false, description: "", enumValues: [], defaultValue: "", ...more });
  const place = { threadId: "t-1", cwd: "/wt/app" };
  const cases: { name: string; args: Record<string, string>; specs: ArgSpecView[]; place?: typeof place; want: Record<string, string> }[] = [
    { name: "the thread for an arg that defaults to it", args: { prompt: "hi" }, specs: [spec("created-by", { defaultToThreadEnv: true }), spec("prompt")], want: { prompt: "hi", "created-by": "t-1" } },
    { name: "a page's own value wins", args: { "created-by": "t-2" }, specs: [spec("created-by", { defaultToThreadEnv: true })], want: { "created-by": "t-2" } },
    { name: "no thread when the page narrowed the call itself", args: { project: "p-2" }, specs: [spec("project"), spec("thread", { defaultToThreadEnv: true, threadEnvUnless: ["project", "worktree"] })], want: { project: "p-2" } },
    { name: "the thread when nothing narrows it", args: {}, specs: [spec("project"), spec("thread", { defaultToThreadEnv: true, threadEnvUnless: ["project", "worktree"] })], want: { thread: "t-1" } },
    { name: "an explicit empty value stays (the CLI's --flag=)", args: { "created-by": "" }, specs: [spec("created-by", { defaultToThreadEnv: true })], want: { "created-by": "" } },
    { name: "the thread's checkout for an arg that defaults to the cwd", args: {}, specs: [spec("cwd", { type: "path", defaultToCwd: true })], want: { cwd: "/wt/app" } },
    { name: "the cwd the page passed", args: { here: "/elsewhere" }, specs: [spec("here", { type: "path", defaultToCwd: true })], want: { here: "/elsewhere" } },
    { name: "no cwd when the thread's checkout is unknown", args: {}, specs: [spec("here", { type: "path", defaultToCwd: true })], place: { threadId: "t-1", cwd: "" }, want: {} },
    { name: "a verb that starts a thread does not move the view", args: { prompt: "go" }, specs: [spec("prompt"), spec("focus", { type: "bool", defaultValue: "true" })], want: { prompt: "go", focus: "false" } },
    { name: "unless the page asks", args: { focus: "true" }, specs: [spec("focus", { type: "bool", defaultValue: "true" })], want: { focus: "true" } },
    { name: "a focus that is off by default is left alone", args: {}, specs: [spec("focus", { type: "bool" })], want: {} },
    { name: "nothing else", args: {}, specs: [spec("prompt")], want: {} },
    { name: "a page with no thread sends no thread, as the CLI outside one", args: { prompt: "hi" }, specs: [spec("created-by", { defaultToThreadEnv: true }), spec("prompt")], place: { threadId: "", cwd: "" }, want: { prompt: "hi" } },
  ];
  for (const c of cases) {
    it(c.name, () => {
      expect(fillPageArgs(c.args, c.specs, c.place ?? place)).toEqual(c.want);
    });
  }
});

describe("a read and a watch", () => {
  const parse = (m: object) => parsePageMessage({ cf: 1, id: "r1", ...m });

  it.each([
    [{ type: "cf:read", name: "pr.list" }, { kind: "read", id: "r1", name: "pr.list", args: {} }],
    [{ type: "cf:watch", name: "pr.get", args: { number: 7 }, select: ["title"] }, { kind: "watch", id: "r1", name: "pr.get", args: { number: 7 }, select: ["title"] }],
    [{ type: "cf:unwatch" }, { kind: "unwatch", id: "r1" }],
    [{ type: "cf:read" }, { kind: "bad", id: "r1", call: "cf.read", message: "cf:read needs a name" }],
    [{ type: "cf:watch", name: "pr.get", args: [] }, { kind: "bad", id: "r1", call: "cf.watch", message: "cf:watch args must be an object" }],
    [{ type: "cf:read", name: "pr.get", args: { repo: "x".repeat(8192) } }, { kind: "bad", id: "r1", call: "cf.read", message: "cf:read args are too large" }],
  ])("%o", (m, want) => {
    expect(parse(m)).toEqual(want);
  });
});

describe("replies", () => {
  it("ready names the thread, and the commands cf.run runs (sorted)", () => {
    const theme = { id: "github-dark", scheme: "dark" as const, vars: { "--cf-text": "#ffffff" } };
    expect(readyMessage({ kind: "thread", thread: { id: "t", name: "Fix" } }, theme, { n: "3" }, ["plugin.notes.post", "plugin.notes.add"])).toEqual({
      type: "cf:ready",
      cf: 1,
      thread: { id: "t", name: "Fix" },
      theme,
      verbs: ["plugin.notes.add", "plugin.notes.post"],
      storage: { n: "3" },
      actions: expect.arrayContaining(["pr.close", "file.open"]) as string[],
      refusal: "",
    });
  });
  it("ready for a page alone has no thread, and storage, fetch and verbs all the same", () => {
    const m = readyMessage({ kind: "page" }, { id: "x", scheme: "light", vars: {} }, { n: "3" }, ["plugin.notes.add"]);
    expect(m).toMatchObject({ thread: null, verbs: ["plugin.notes.add"], storage: { n: "3" }, refusal: "" });
  });
  it("ready with no bridge offers nothing and says why", () => {
    const m = readyMessage({ kind: "none", refusal: "this page is not trusted to use Code Foundry" }, { id: "x", scheme: "light", vars: {} }, { n: "3" }, ["plugin.notes.add"]);
    expect(m).toMatchObject({ thread: null, verbs: [], actions: [], storage: {}, refusal: "this page is not trusted to use Code Foundry" });
  });
  it.each([
    ["its JSON, and its text beside", { message: "done", resultJson: '{"a":1}' }, { ok: true, data: { a: 1 }, message: "done" }],
    ["no data when it has none", { message: "", resultJson: "" }, { ok: true, data: null }],
    ["a failure, with what it found, for an exit code of its own", { message: "2 of 3 failed", resultJson: '{"failed":2}', exitCode: 1 }, { ok: false, code: "failed", error: "2 of 3 failed", data: { failed: 2 } }],
    ["a failure that says so when it printed nothing", { message: "", resultJson: "", exitCode: 3 }, { ok: false, code: "failed", error: "the command ended with code 3" }],
  ])("a command's result is %s", (_name, res, want) => {
    expect(runResult(res)).toEqual(want);
  });
  it("a declined call says what was already done", () => {
    expect(declinedRun({ message: "removed 2" })).toEqual({ ok: false, code: "declined", error: "the user declined, after this: removed 2" });
    expect(declinedRun(null)).toEqual({ ok: false, code: "declined", error: "the user declined" });
  });
  it("resultJson tolerates text that is not JSON", () => {
    expect(resultJson("not json")).toBeNull();
  });
});
