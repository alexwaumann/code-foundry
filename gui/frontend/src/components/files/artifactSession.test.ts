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
function open(background?: (approved: boolean) => void) {
  const post = vi.fn();
  const focusShell = vi.fn();
  const show = vi.fn<(value: ArtifactPrompt | null) => void>();
  const port = { post, focusShell } as unknown as PageHandle;
  const session = new ArtifactSession(doc, port, show, undefined, background);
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
  it("checks an active watch on page changes without disclosing extra groups to permission listeners", async () => {
    const { session, post } = open();
    const access = vi.spyOn(session.resources, "setAccess");
    vi.spyOn(session.resources, "activeGroups", "get").mockReturnValue(new Set(["pr.read"]));
    invoke.mockResolvedValueOnce(result({ "app.read": "deny" }))
      .mockResolvedValue(result({ "app.read": "allow", "pr.read": "allow" }));
    session.request(1, ["app.read"]);
    await vi.waitFor(() => { expect(post).toHaveBeenCalledTimes(1); });
    pageAnswered(doc.path);
    await vi.waitFor(() => { expect(access).toHaveBeenCalledWith("pr.read", true); });
    expect(post).toHaveBeenLastCalledWith({ type: "cf:view:permissions", decisions: { "app.read": "allow" } }, "*");
    invoke.mockResolvedValue(result({ "app.read": "allow", "pr.read": "allow" }, "new", "replacement"));
    pageAnswered(doc.path);
    await vi.waitFor(() => { expect(access).toHaveBeenLastCalledWith("pr.read", false); });
    expect(post).toHaveBeenLastCalledWith({ type: "cf:view:permissions", decisions: {} }, "*");
  });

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

  it("withdraws visible and queued questions on hide without suppressing a later foreground request", async () => {
    const a = open(), b = open();
    invoke.mockResolvedValue(result({ "background.active": "ask" }));
    a.session.request(1, ["background.active"]);
    b.session.request(2, ["background.active"]);
    await vi.waitFor(() => { expect(a.current()).toBeTruthy(); });
    const stale = a.current();
    b.session.setHidden(true);
    b.session.setHidden(false);
    a.session.setHidden(true);
    stale?.answer("allow");
    await vi.waitFor(() => { expect(b.post).toHaveBeenCalledTimes(1); });
    expect(b.show).not.toHaveBeenCalled();
    expect(a.current()).toBeNull();
    expect(a.post.mock.lastCall?.[0]).toMatchObject({ id: 1, result: { reason: "cancelled" } });
    a.session.request(3, ["background.active"]);
    expect(a.post.mock.lastCall?.[0]).toMatchObject({ id: 3, result: { reason: "cancelled" } });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
    a.session.setHidden(false);
    a.session.request(4, ["background.active"]);
    await vi.waitFor(() => { expect(a.current()).toBeTruthy(); });
    a.current()?.answer("cancelled");
    await vi.waitFor(() => { expect(a.post).toHaveBeenCalledTimes(3); });
  });

  it("uses only requested verified grants and stops immediately when the document changes", async () => {
    const allowed = vi.fn(), { session, post } = open(allowed);
    const feeds = vi.spyOn(session.resources, "setHidden");
    const answers = { "pr.read": "allow", "background.active": "allow" };
    invoke.mockResolvedValue(result(answers));
    session.request(1, ["pr.read"]);
    await vi.waitFor(() => { expect(post).toHaveBeenCalledOnce(); });
    expect(allowed).not.toHaveBeenCalled();
    session.request(2, ["background.active"]);
    await vi.waitFor(() => { expect(allowed).toHaveBeenLastCalledWith(true); });
    session.setHidden(true, true);
    invoke.mockResolvedValue(result(answers, "r2", "replaced"));
    pageAnswered(doc.path);
    await vi.waitFor(() => { expect(allowed).toHaveBeenLastCalledWith(false); });
    expect(feeds).toHaveBeenLastCalledWith(true, false);
    session.setHidden(true);
    expect(feeds).toHaveBeenLastCalledWith(true, false);
    session.setHidden(false);
    session.setHidden(true);
    expect(feeds).toHaveBeenLastCalledWith(true, undefined);
  });

  it("does not notify again for a denial already returned by request or a prior refresh", async () => {
    const { session, post } = open();
    const access = vi.spyOn(session.resources, "setAccess");
    invoke.mockResolvedValue(result({ "pr.read": "deny" }));
    session.request(1, ["pr.read"]);
    await vi.waitFor(() => { expect(post).toHaveBeenCalledTimes(1); });
    pageAnswered(doc.path);
    await vi.waitFor(() => { expect(access).toHaveBeenCalledTimes(2); });
    expect(post).toHaveBeenCalledTimes(1);
    invoke.mockResolvedValue(result({ "pr.read": "allow" }));
    pageAnswered(doc.path);
    await vi.waitFor(() => { expect(post).toHaveBeenCalledTimes(2); });
    pageAnswered(doc.path);
    await vi.waitFor(() => { expect(access).toHaveBeenCalledTimes(4); });
    expect(post).toHaveBeenCalledTimes(2);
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
