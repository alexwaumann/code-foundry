import { afterEach, describe, expect, it, vi } from "vitest";
import { pageAnswered, usePageAnswers } from "@/stores/pageAnswers";
import { ArtifactSession, type ArtifactPrompt } from "./artifactSession";
import type { PageHandle } from "./NativePage";

const { invoke, save } = vi.hoisted(() => ({ invoke: vi.fn(), save: vi.fn() }));
vi.mock("@/stores/context", () => ({ getUiContext: () => ({}) }));
vi.mock("@/api/command", () => ({ invokeCommand: invoke }));
vi.mock("@/stores/commands", () => ({ runCommandForResult: save }));

const doc = { path: "/home/board.html", artifactId: "a", documentId: "d" };
const sessions: ArtifactSession[] = [];
function open() {
  const post = vi.fn();
  const focusShell = vi.fn();
  const show = vi.fn<(value: ArtifactPrompt | null) => void>();
  const port = { post, focusShell } as unknown as PageHandle;
  const session = new ArtifactSession(doc, port, show);
  sessions.push(session);
  return { session, post, show, focusShell, current: () => show.mock.lastCall?.[0] };
}

function result(answers: Record<string, string>, revision = "r1", document = doc.documentId) {
  const groups = Object.entries(answers).map(([name, decision]) => ({ name, decision, description: "host " + name }));
  return { resultJson: JSON.stringify({ path: doc.path, artifact_id: doc.artifactId, document_id: document, revision, groups }) };
}

afterEach(() => {
  for (const session of sessions.splice(0)) session.close();
  usePageAnswers.setState({ byPath: {}, byThread: {}, all: 0 });
  invoke.mockReset();
  save.mockReset();
});

describe("artifact document permissions", () => {
  it.each(["allow", "deny"])("records one %s for only unanswered groups and returns requested decisions", async choice => {
    const tab = open();
    invoke.mockResolvedValue(result({ "app.read": "allow", "pr.read": "deny", "threads.read": "ask", "projects.read": "ask" }));
    save.mockResolvedValue(result({ "app.read": "allow", "pr.read": "deny", "threads.read": choice, "projects.read": choice }, "saved"));
    tab.session.request(1, ["pr.read", "projects.read", "threads.read"]);
    await vi.waitFor(() => { expect(tab.current()).toBeTruthy(); });
    expect(invoke).toHaveBeenCalledWith("page.permissions.get", {}, { path: doc.path, request: "pr.read\nprojects.read\nthreads.read" }, undefined, expect.anything());
    const prompt = tab.current();
    expect(prompt?.groups.map(g => g.name)).toEqual(["threads.read", "projects.read"]);
    prompt?.answer(choice as "allow" | "deny");
    prompt?.answer("deny");
    await vi.waitFor(() => { expect(tab.post).toHaveBeenCalledWith({
      type: "cf:view:response", id: 1,
      result: { ok: true, data: { "pr.read": "deny", "threads.read": choice, "projects.read": choice } },
    }, "*"); });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith("page.permissions.set", { path: doc.path, artifact: "a", revision: "r1", [choice]: "threads.read\nprojects.read" }, expect.anything());
  });

  it("serializes split panes and rechecks the waiting copy after the first one answers", async () => {
    const pane = open(), other = open();
    invoke.mockResolvedValueOnce(result({ "pr.read": "ask" })).mockResolvedValue(result({ "pr.read": "deny" }));
    save.mockResolvedValue(result({ "pr.read": "deny" }, "saved"));
    pane.session.request(1, ["pr.read"]);
    other.session.request(2, ["pr.read"]);
    await vi.waitFor(() => { expect(pane.current()).toBeTruthy(); });
    expect(invoke).toHaveBeenCalledTimes(1);
    pane.current()?.answer("deny");
    await vi.waitFor(() => { expect(other.post).toHaveBeenCalledWith({ type: "cf:view:response", id: 2, result: { ok: true, data: { "pr.read": "deny" } } }, "*"); });
    expect(other.show).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("retires a stale prompt and never replays a conflicting click", async () => {
    const tab = open();
    invoke.mockResolvedValueOnce(result({ "pr.read": "ask", "projects.read": "ask" }))
      .mockResolvedValue(result({ "pr.read": "deny", "projects.read": "ask" }, "new"));
    tab.session.request(3, ["pr.read", "projects.read"]);
    await vi.waitFor(() => { expect(tab.current()).toBeTruthy(); });
    const old = tab.current();
    pageAnswered(doc.path);
    old?.answer("allow");
    await vi.waitFor(() => { expect(tab.current()?.groups.map(g => g.name)).toEqual(["projects.read"]); });
    expect(save).not.toHaveBeenCalled();
    save.mockResolvedValue(null);
    tab.current()?.answer("allow");
    await vi.waitFor(() => { expect(tab.post.mock.lastCall?.[0]).toMatchObject({ id: 3, result: { ok: false } }); });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith("page.permissions.set", expect.objectContaining({ revision: "new", allow: "projects.read" }), expect.anything());
  });

  it("never replies across document lifetimes or leaves the next prompt blocked", async () => {
    const tab = open(), next = open();
    invoke.mockResolvedValue(result({ "pr.read": "ask" }));
    tab.session.request(1, ["pr.read"]);
    next.session.request(1, ["pr.read"]);
    await vi.waitFor(() => { expect(tab.current()).toBeTruthy(); });
    const old = tab.current();
    tab.session.close();
    old?.answer("allow");
    await vi.waitFor(() => { expect(next.current()).toBeTruthy(); });
    expect(tab.post).not.toHaveBeenCalled();
    next.current()?.answer("cancelled");
    await vi.waitFor(() => { expect(next.post).toHaveBeenCalledTimes(1); });
    next.session.request(2, ["pr.read"]);
    await vi.waitFor(() => { expect(next.post).toHaveBeenCalledTimes(2); });
    expect(next.focusShell).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
  });

  it("follows revocation only for requested groups and clears them when verification is lost", async () => {
    const tab = open();
    invoke.mockResolvedValueOnce(result({ "pr.read": "allow" }))
      .mockResolvedValueOnce(result({ "pr.read": "deny", "app.read": "allow" }, "new"))
      .mockResolvedValue(result({ "pr.read": "allow" }, "new", "replacement"));
    tab.session.request(1, ["pr.read"]);
    await vi.waitFor(() => { expect(tab.post).toHaveBeenCalledTimes(1); });
    pageAnswered("/other");
    expect(invoke).toHaveBeenCalledTimes(1);
    pageAnswered(doc.path);
    await vi.waitFor(() => { expect(tab.post).toHaveBeenLastCalledWith({ type: "cf:view:permissions", decisions: { "pr.read": "deny" } }, "*"); });
    pageAnswered(doc.path);
    await vi.waitFor(() => { expect(tab.post).toHaveBeenLastCalledWith({ type: "cf:view:permissions", decisions: {} }, "*"); });
    expect(tab.show).not.toHaveBeenCalled();
  });
});
