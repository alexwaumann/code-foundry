import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Code } from "@connectrpc/connect";
import { dismissNotice } from "@/lib/notify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadItemView, ThreadPendingView, ThreadRequestView } from "@/api/thread";
import { dropToasterTimers } from "@/test/toaster";

vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));

const { daemon, invocationsOf, refuse, resetDaemon } = await import("@/test/daemonFakes");
const { CF, thread } = await import("@/test/projectsWorld");
const { Toaster } = await import("@/components/ui/sonner");
const { useCommandsStore } = await import("@/stores/commands");
const { applyWatchBatch, useThreadStore, useOpenRequests } = await import("@/stores/thread");
const { useThreadsStore } = await import("@/stores/threads");
const { ThreadContext } = await import("./context");
const { PendingPrompts } = await import("./PendingPrompt");


/**
 * The docked prompts (PendingPrompts) over the mock's scripted s-r1 requests (mock/thread.ts:
 * the "permission", "question", "multi", "parallel" and "subagent" states), answering through
 * the faked daemon's thread.respond. What the thread does after an answer (Claude's reply, the
 * denied row) is the daemon's script and stays out of here.
 */

const PUSH = "git push --force-with-lease origin cf/pr-badge-stale";
const base = { parentToolUseId: "", createdAtMs: 1, updatedAtMs: 1, streaming: false };

const QUESTIONS = {
  questions: [
    {
      question: "The branch was rebased onto main, so a plain push will be rejected. How should I push?",
      header: "Push",
      multiSelect: false,
      options: [
        { label: "Force with lease (Recommended)", description: "Overwrites the remote branch only if nobody else pushed to it" },
        { label: "Push to a new branch", description: "cf/pr-badge-stale-2, then retarget PR #63" },
        { label: "Don't push", description: "Leave the commits local" },
      ],
    },
    {
      question: "Should I also update the PR description?",
      header: "PR text",
      multiSelect: false,
      options: [
        { label: "Yes", description: "Mention the fingerprint change" },
        { label: "No", description: "" },
      ],
    },
  ],
};

const MULTI = {
  questions: [
    {
      question: "Which checks should I run before pushing?",
      header: "Checks",
      multiSelect: true,
      options: [
        { label: "go test ./...", description: "The whole suite (about 40 s)" },
        { label: "go vet ./...", description: "" },
        { label: "staticcheck", description: "Lint, as CI does" },
      ],
    },
  ],
};

const PUSH_RULES = JSON.stringify([{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "git push:*" }], behavior: "allow", destination: "session" }]);
const ACCEPT_EDITS = JSON.stringify([{ type: "setMode", mode: "acceptEdits", destination: "session" }]);

function request(over: Partial<ThreadRequestView>): ThreadRequestView {
  return {
    requestId: "",
    toolName: "",
    displayName: "",
    title: "",
    description: "",
    toolUseId: "",
    agentId: "",
    blockedPath: "",
    decisionReason: "",
    inputJson: "",
    suggestionsJson: "",
    state: "pending",
    decision: "",
    message: "",
    answers: {},
    ...over,
  };
}

let ord = 0;
function tool(id: string, name: string, input: object, parentToolUseId = ""): ThreadItemView {
  return { ...base, id, ordinal: ++ord, parentToolUseId, kind: "tool", toolUseId: id, name, inputJson: JSON.stringify(input), status: "running", output: "", isError: false, resultJson: "" };
}
function perm(id: string, r: Partial<ThreadRequestView>): ThreadItemView {
  return { ...base, id, ordinal: ++ord, kind: "permission", request: request(r) };
}
function question(id: string, r: Partial<ThreadRequestView>): ThreadItemView {
  return { ...base, id, ordinal: ++ord, kind: "question", request: request({ toolName: "AskUserQuestion", ...r }) };
}
const text = (id: string, t: string): ThreadItemView => ({ ...base, id, ordinal: ++ord, kind: "text", text: t });

interface World {
  items: ThreadItemView[];
  pending: ThreadPendingView[];
}

/** The mock's states, as the Watch's snapshot brings them. */
function world(state: "permission" | "question" | "multi" | "parallel" | "subagent" | "mixed"): World {
  ord = 0;
  const intro = text("t0", "All 412 tests pass.");
  switch (state) {
    case "permission": {
      const call = tool("tu-push", "Bash", { command: PUSH, description: "Force-push the rebased branch so PR #63 picks up the fix." });
      const p = perm("perm-push", {
        requestId: "req-push",
        toolName: "Bash",
        displayName: "Bash",
        toolUseId: "tu-push",
        inputJson: call.kind === "tool" ? call.inputJson : "",
        description: "Force-push the rebased branch so PR #63 picks up the fix.",
        decisionReason: "Accept edits asks before commands",
        suggestionsJson: PUSH_RULES,
      });
      return { items: [intro, call, p], pending: [{ requestId: "req-push", itemId: p.id, question: false, toolName: "Bash", summary: `Bash ${PUSH}` }] };
    }
    case "question":
    case "multi": {
      const input = state === "question" ? QUESTIONS : MULTI;
      const call = tool("tu-q", "AskUserQuestion", input);
      const requestId = state === "question" ? "req-push-q" : "req-checks";
      const q = question("q", { requestId, toolUseId: "tu-q", inputJson: JSON.stringify(input) });
      return { items: [intro, call, q], pending: [{ requestId, itemId: q.id, question: true, toolName: "AskUserQuestion", summary: input.questions[0]?.question ?? "" }] };
    }
    case "parallel": {
      const edit = tool("tu-edit", "Edit", { file_path: `${CF}/internal/store/pr/poller.go`, old_string: "\tif fp == prev {\n\t\treturn\n\t}", new_string: "\tif fp == prev && !force {\n\t\treturn\n\t}" });
      const editPerm = perm("perm-edit", { requestId: "req-edit", toolName: "Edit", displayName: "Edit", toolUseId: "tu-edit", inputJson: edit.kind === "tool" ? edit.inputJson : "", description: "poller.go", suggestionsJson: ACCEPT_EDITS });
      const push = tool("tu-push", "Bash", { command: PUSH, description: "Force-push the rebased branch so PR #63 picks up the fix." });
      const pushPerm = perm("perm-push", {
        requestId: "req-push",
        toolName: "Bash",
        displayName: "Bash",
        toolUseId: "tu-push",
        inputJson: push.kind === "tool" ? push.inputJson : "",
        description: "Force-push the rebased branch so PR #63 picks up the fix.",
        suggestionsJson: PUSH_RULES,
      });
      return {
        items: [intro, edit, editPerm, push, pushPerm],
        pending: [
          { requestId: "req-edit", itemId: editPerm.id, question: false, toolName: "Edit", summary: "Edit poller.go" },
          { requestId: "req-push", itemId: pushPerm.id, question: false, toolName: "Bash", summary: `Bash ${PUSH}` },
        ],
      };
    }
    case "mixed": {
      // A permission docked ahead of a question: the editor's digit must reach neither.
      const p = world("permission");
      const qw = world("question");
      return { items: [...p.items, ...qw.items.slice(1)], pending: [...p.pending, ...qw.pending] };
    }
    case "subagent": {
      const agent = tool("tu-agent", "Agent", { description: "Write the changelog entry", subagent_type: "general-purpose", prompt: "Add a CHANGELOG.md entry for the force-push fix." });
      const write = tool("tu-write", "Write", { file_path: `${CF}/CHANGELOG.md`, content: "## Unreleased\n" }, "tu-agent");
      const p = perm("perm-sub", {
        requestId: "req-sub",
        toolName: "Write",
        displayName: "Write",
        toolUseId: "tu-write",
        agentId: "a69def54e0124efca",
        inputJson: write.kind === "tool" ? write.inputJson : "",
        description: "CHANGELOG.md",
        suggestionsJson: ACCEPT_EDITS,
      });
      return { items: [intro, agent, write, p], pending: [{ requestId: "req-sub", itemId: p.id, question: false, toolName: "Write", summary: "Write CHANGELOG.md" }] };
    }
  }
}

function publish(w: World): void {
  useThreadStore.setState((s) => ({
    logs: { ...s.logs, "s-r1": { seq: w.items.length, byId: Object.fromEntries(w.items.map((it) => [it.id, it])), order: w.items.map((it) => it.id), pending: w.pending, mcp: null, commands: [], agents: [] } },
    synced: { ...s.synced, "s-r1": true },
  }));
}

const refocus = vi.fn();
function Dock() {
  const open = useOpenRequests("s-r1");
  return open.length > 0 ? <PendingPrompts pending={open} refocus={refocus} /> : null;
}

function mount(w: World) {
  publish(w);
  return render(
    <ThreadContext.Provider value={{ threadId: "s-r1", cwd: CF }}>
      <Dock />
      <Toaster theme="dark" />
    </ThreadContext.Provider>,
  );
}

const frames: FrameRequestCallback[] = [];
function flushFrames(): void {
  act(() => {
    for (const cb of frames.splice(0)) cb(0);
  });
}

const responds = () => invocationsOf("thread.respond").map((i) => i.args);

dropToasterTimers(); // before the file's hooks: the Toaster mounts on fake timers

beforeEach(() => {
  resetDaemon();
  refocus.mockClear();
  useCommandsStore.setState({ commands: [{ name: "thread.respond", title: "Answer Thread Request" } as never] });
  useThreadsStore.setState({ byId: { "s-r1": thread("s-r1", { permissionMode: "accept-edits" }) }, order: ["s-r1"] });
  // requestAnimationFrame focuses the deny reason and the Other field: flushFrames runs them.
  frames.length = 0;
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => frames.push(cb));
});

afterEach(() => {
  act(() => {
    dismissNotice();
  });
  cleanup();
  vi.restoreAllMocks();
  useThreadStore.setState({ logs: {}, synced: {}, answering: {}, drafts: {} });
});

const prompt = () => screen.getByTestId("thread-permission");
const q = () => screen.getByTestId("thread-question");
const radios = () => within(q()).getAllByRole("radio");

describe("the permission prompt", () => {
  it("asks to run the command, gives the mode hint once (the CLI's reason says the same), adds the session rule; no keys as text", () => {
    mount(world("permission"));
    expect(prompt().textContent).toContain("Allow Claude to run this command?");
    expect(prompt().textContent).toContain(PUSH);
    expect(prompt().textContent).toContain("Allow once");
    expect(screen.getByTestId("thread-permission-hint").textContent).toBe("Accept Edits asks before commands");
    expect(screen.queryByTestId("thread-permission-why")).toBeNull();
    // Digits still answer (request shortcuts), but the card does not spell them out; its title has no glyph or tool beside it.
    expect(prompt().querySelectorAll("kbd")).toHaveLength(0);
    expect(prompt().querySelector(".pend-h svg")).toBeNull();
    expect(prompt().querySelector(".request-meta")).toBeNull();
    expect([...prompt().querySelectorAll(".acts button")].map((b) => [b.textContent, b.className.includes("primary")])).toEqual([["Deny…", false], ["Allow for session…", false], ["Allow once", true]]);
    expect(screen.getByTestId("thread-permission-allow")).toBeTruthy();
    expect(screen.getByTestId("thread-permission-allow-session")).toBeTruthy();
    expect(screen.getByTestId("thread-permission-deny")).toBeTruthy();
  });

  it.each(["", "This changes a shared branch."])("Auto only gives a reason when the request supplies it (%j)", (decisionReason) => {
    const w = world("permission");
    const item = w.items.find((it) => it.kind === "permission");
    if (!item) throw new Error("missing permission");
    item.request.decisionReason = decisionReason;
    useThreadsStore.setState({ byId: { "s-r1": thread("s-r1", { permissionMode: "auto" }) } });
    mount(w);
    expect(screen.getByTestId("thread-permission-hint").textContent).toBe(decisionReason ? "Auto" : "Auto · Approval requested.");
    expect(screen.queryByTestId("thread-permission-why")?.textContent ?? "").toBe(decisionReason);
  });

  it("Deny opens the reason, focused; Enter denies with it and the prompt leaves", async () => {
    mount(world("permission"));
    fireEvent.click(screen.getByTestId("thread-permission-deny"));
    flushFrames();
    const reason = screen.getByTestId("thread-deny-reason");
    expect(document.activeElement).toBe(reason);
    fireEvent.change(reason, { target: { value: "Use the staging branch instead" } });
    fireEvent.submit(reason.closest("form") as HTMLFormElement);
    await waitFor(() => {
      expect(responds()).toEqual([{ thread: "s-r1", request: "req-push", decision: "deny", message: "Use the staging branch instead" }]);
    });
    expect(screen.queryByTestId("thread-permission")).toBeNull();
  });

  it("Allow answers at once: one thread.respond, the prompt gone before the daemon replies", async () => {
    let release: () => void = () => undefined;
    daemon.handlers.set("thread.respond", () => new Promise((r) => (release = () => { r({ message: "", resultJson: "" }); })));
    mount(world("permission"));
    fireEvent.click(screen.getByTestId("thread-permission-allow"));
    expect(screen.queryByTestId("thread-permission")).toBeNull();
    expect(responds()).toEqual([{ thread: "s-r1", request: "req-push", decision: "allow" }]);
    expect(refocus).toHaveBeenCalled();
    await act(async () => {
      release();
      await Promise.resolve();
    });
    expect(screen.queryByTestId("thread-permission")).toBeNull();
  });

  it("an answer to a request Claude withdrew meanwhile: a plain notice, no error, the prompt stays gone", async () => {
    daemon.handlers.set("thread.respond", () => {
      throw refuse("no pending request req-push", Code.NotFound);
    });
    mount(world("permission"));
    fireEvent.click(screen.getByTestId("thread-permission-allow"));
    expect(await screen.findByText("Claude no longer needs that answer")).toBeTruthy();
    expect(screen.queryByText("Answer Thread Request failed")).toBeNull();
    expect(screen.queryByTestId("thread-permission")).toBeNull();
  });
});

describe("request shortcuts", () => {
  it("ignores key repeats and lets Escape cancel scope review without a response", () => {
    mount(world("permission"));
    fireEvent.keyDown(prompt(), { key: "1", repeat: true });
    fireEvent.keyDown(prompt(), { key: "2" });
    expect(screen.getByTestId("thread-session-scope").textContent).toContain("Bash(git push:*)");
    // The second question takes the first's place in the card, with Back.
    expect(screen.getByTestId("thread-session-title").textContent).toBe("Allow this action and update permissions for this thread for this session?");
    expect(screen.queryByTestId("thread-permission-allow")).toBeNull();
    expect(screen.getByTestId("thread-session-back").textContent).toBe("Back");
    fireEvent.keyDown(prompt(), { key: "Escape" });
    expect(screen.queryByTestId("thread-session-scope")).toBeNull();
    expect(screen.queryByTestId("thread-session-title")).toBeNull();
    expect(responds()).toEqual([]);
  });

  it.each([
    ["1", "allow"],
    ["2", "allow-session"],
  ])("the focused permission answers its %s", async (key, decision) => {
    mount(world("permission"));
    prompt().focus();
    fireEvent.keyDown(prompt(), { key });
    if (decision === "allow-session") {
      expect(responds()).toEqual([]);
      fireEvent.keyDown(prompt(), { key: "Enter" });
    }
    await waitFor(() => {
      expect(responds()).toEqual([{ thread: "s-r1", request: "req-push", decision }]);
    });
  });

  it("the focused permission's 3 opens the deny reason", () => {
    mount(world("permission"));
    prompt().focus();
    fireEvent.keyDown(prompt(), { key: "3" });
    flushFrames();
    expect(document.activeElement).toBe(screen.getByTestId("thread-deny-reason"));
    expect(responds()).toEqual([]);
  });

  it("only the visible request is a composer stop and switches keep custom answers", () => {
    mount(world("mixed"));
    expect(prompt().hasAttribute("data-compose-stop")).toBe(true);
    expect(screen.queryByTestId("thread-question")).toBeNull();
    fireEvent.keyDown(prompt(), { key: "ArrowRight" });
    expect(q().hasAttribute("data-compose-stop")).toBe(true);
    fireEvent.keyDown(q(), { key: "4" });
    fireEvent.change(screen.getByLabelText("Other answer"), { target: { value: "Hold off" } });
    fireEvent.click(screen.getByTestId("needs-stepper-prev"));
    expect(screen.queryByTestId("thread-question")).toBeNull();
    fireEvent.click(screen.getByTestId("needs-stepper-next"));
    expect(screen.getByLabelText("Other answer")).toHaveProperty("value", "Hold off");
    expect(document.activeElement).toBe(screen.getByLabelText("Other answer"));
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    fireEvent.keyDown(q(), { key: "ArrowLeft" });
    fireEvent.keyDown(prompt(), { key: "ArrowRight", repeat: true });
    expect(document.activeElement).toBe(q());
    expect(responds()).toEqual([]);
  });
});

describe("parallel requests", () => {
  it("a failed denial returns with its field, separate from the next request's draft until resolution", async () => {
    daemon.handlers.set("thread.respond", () => { throw refuse("Try again", Code.Unavailable); });
    const w = world("parallel");
    mount(w);
    const reason = () => screen.getByTestId("thread-deny-reason");
    fireEvent.keyDown(prompt(), { key: "3" });
    fireEvent.change(reason(), { target: { value: "Check the edit" } });
    fireEvent.click(screen.getByTestId("thread-deny-submit"));
    await waitFor(() => { expect(screen.getByTestId("needs-stepper-prev")).toHaveProperty("disabled", false); });
    expect(screen.queryByTestId("thread-deny-reason")).toBeNull();
    fireEvent.keyDown(prompt(), { key: "3" });
    expect(reason()).toHaveProperty("value", "");
    fireEvent.change(reason(), { target: { value: "Check the branch" } });
    fireEvent.click(screen.getByTestId("needs-stepper-prev"));
    expect(reason()).toHaveProperty("value", "Check the edit");
    expect(document.activeElement).toBe(reason());
    fireEvent.keyDown(reason(), { key: "Enter", repeat: true });
    expect(responds()).toEqual([{ thread: "s-r1", request: "req-edit", decision: "deny", message: "Check the edit" }]);
    act(() => { applyWatchBatch("s-r1", [{ kind: "pending", threadId: "s-r1", seq: 6, pending: w.pending.slice(1) }]); });
    expect(useThreadStore.getState().drafts["s-r1"]?.["req-edit"]).toBeUndefined();
    expect(reason()).toHaveProperty("value", "Check the branch");
  });

  it("show the oldest first; an Edit says what it changes and shows the change; each is answerable, the older by key while focused", async () => {
    mount(world("parallel"));
    const stack = screen.getByTestId("thread-prompts");
    expect(stack.getAttribute("data-count")).toBe("2");
    const edit = within(stack).getByTestId("thread-permission");
    expect(edit.textContent).toContain("Allow Claude to edit internal/store/pr/poller.go?");
    fireEvent.click(screen.getByTestId("thread-permission-allow-session"));
    expect(screen.getByTestId("thread-session-scope").textContent).toContain("Switch to Accept Edits");
    fireEvent.keyDown(edit, { key: "Escape" });
    expect(within(edit).getByTestId("thread-permission-hint").textContent).toBe("Accept Edits asks for files outside the project");


    const diff = within(edit).getByTestId("thread-permission-diff");
    expect(diff.textContent).toContain("+1");

    // The diff itself renders in @pierre/diffs' shadow root (e2e reads its lines).
    expect(within(diff).getByTestId("thread-diff").querySelector("diffs-container")).not.toBeNull();
    expect(within(diff).getByRole("button", { name: /Hide the change/ })).toBeTruthy();

    // The newer one first, by click: the older stays.
    fireEvent.click(screen.getByTestId("needs-stepper-next"));
    expect(prompt().textContent).toContain(PUSH);
    fireEvent.click(screen.getByTestId("thread-permission-allow"));
    expect(screen.getAllByTestId("needs-stepper-dot")[1]).toHaveProperty("disabled", true);
    expect(screen.getByTestId("thread-prompts").getAttribute("data-count")).toBe("1");
    expect(responds()).toEqual([{ thread: "s-r1", request: "req-push", decision: "allow" }]);
    // Then the older by its key, focused (the editor's digits are not a permission's).
    const older = screen.getByTestId("thread-permission");
    older.focus();
    fireEvent.keyDown(older, { key: "1" });
    await waitFor(() => {
      expect(responds()).toEqual([
        { thread: "s-r1", request: "req-push", decision: "allow" },
        { thread: "s-r1", request: "req-edit", decision: "allow" },
      ]);
    });
    expect(screen.queryByTestId("thread-prompts")).toBeNull();
  });
});

describe("a subagent's request", () => {
  it("names the agent that asked: its Agent call's type and description, not a bare subagent", async () => {
    mount(world("subagent"));
    expect(prompt().textContent).toContain("CHANGELOG.md");
    expect(screen.getByTestId("thread-asking-agent").textContent).toBe("general-purpose · Write the changelog entry");
    fireEvent.click(screen.getByTestId("thread-permission-allow"));
    expect(screen.queryByTestId("thread-permission")).toBeNull();
    await waitFor(() => {
      expect(responds()).toEqual([{ thread: "s-r1", request: "req-sub", decision: "allow" }]);
    });
  });
});

describe("the question prompt", () => {
  it("docks with its pager: 2 questions, 1 of 2, three options and Other; Next goes to the second", () => {
    mount(world("question"));
    expect(q().textContent).toContain(QUESTIONS.questions[0]?.question);
    expect(q().textContent).toContain("1 of 2");
    expect(radios()).toHaveLength(4);
    fireEvent.click(radios()[1] as HTMLElement);
    expect(radios()[1]?.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByTestId("thread-question-next"));
    expect(q().textContent).toContain("2 of 2");
    expect(q().textContent).toContain("Should I also update the PR description?");
  });

  it("single-select, then Other typed on the second page: Enter submits both answers", async () => {
    mount(world("question"));
    fireEvent.click(radios()[0] as HTMLElement);
    fireEvent.click(screen.getByTestId("thread-question-next"));
    expect(q().textContent).toContain("2 of 2");
    fireEvent.click(screen.getByTestId("thread-question-other"));
    const other = within(q()).getByLabelText("Other answer");
    fireEvent.focus(other);
    fireEvent.change(other, { target: { value: "Only the title" } });
    expect(screen.getByTestId("thread-question-other").getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(other, { key: "Enter" });
    await waitFor(() => {
      expect(responds()).toHaveLength(1);
    });
    const sent = responds()[0];
    expect(sent).toMatchObject({ thread: "s-r1", decision: "allow", request: "req-push-q" });
    expect(JSON.parse(sent?.answer ?? "{}")).toEqual({
      "The branch was rebased onto main, so a plain push will be rejected. How should I push?": "Force with lease (Recommended)",
      "Should I also update the PR description?": "Only the title",
    });
    expect(screen.queryByTestId("thread-question")).toBeNull();
  });

  it("keeps a failed answer for retry, then forgets it when the request leaves the pending list", async () => {
    daemon.handlers.set("thread.respond", () => { throw refuse("Try again", Code.Unavailable); });
    mount(world("question"));
    fireEvent.click(radios()[0] as HTMLElement);
    fireEvent.click(screen.getByTestId("thread-question-next"));
    fireEvent.click(screen.getByTestId("thread-question-other"));
    fireEvent.change(screen.getByLabelText("Other answer"), { target: { value: "Only the title" } });
    fireEvent.click(screen.getByTestId("thread-question-next"));
    await waitFor(() => {
      expect(responds()).toHaveLength(1);
      expect(screen.getByLabelText("Other answer")).toHaveProperty("value", "Only the title");
      expect(screen.getByLabelText("Other answer").hasAttribute("data-compose-stop")).toBe(true);
    });
    fireEvent.click(screen.getByTestId("thread-question-back"));
    expect(radios()[0]?.getAttribute("aria-checked")).toBe("true");
    act(() => { applyWatchBatch("s-r1", [{ kind: "pending", threadId: "s-r1", seq: 4, pending: [] }]); });
    expect(useThreadStore.getState().drafts["s-r1"]).toBeUndefined();
  });

  it("a multi-select: checkboxes, two picks, Submit joins them", async () => {
    mount(world("multi"));
    const boxes = within(q()).getAllByRole("checkbox");
    expect(boxes).toHaveLength(4);
    fireEvent.click(boxes[0] as HTMLElement);
    fireEvent.click(boxes[2] as HTMLElement);
    expect(within(q()).getAllByRole("checkbox")[0]?.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByTestId("thread-question-next"));
    await waitFor(() => {
      expect(responds()).toHaveLength(1);
    });
    expect(JSON.parse(responds()[0]?.answer ?? "{}")).toEqual({ "Which checks should I run before pushing?": "go test ./..., staticcheck" });
  });

  it("the focused question's keys: Enter with nothing picked stays, a digit picks, Enter moves on, then submits", async () => {
    mount(world("question"));
    fireEvent.keyDown(q(), { key: "Enter" });
    expect(q().textContent).toContain("1 of 2");
    fireEvent.keyDown(q(), { key: "2" });
    expect(radios()[1]?.getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(q(), { key: "Enter" });
    expect(q().textContent).toContain("2 of 2");
    fireEvent.keyDown(q(), { key: "1" });
    fireEvent.keyDown(q(), { key: "Enter" });
    await waitFor(() => {
      expect(responds()).toHaveLength(1);
    });
    expect(Object.values(JSON.parse(responds()[0]?.answer ?? "{}") as Record<string, string>)).toEqual(["Push to a new branch", "Yes"]);
  });

  it("Escape goes back without skipping, even after picking an answer", () => {
    mount(world("question"));
    fireEvent.keyDown(q(), { key: "1" });
    fireEvent.keyDown(q(), { key: "Escape" });
    expect(refocus).toHaveBeenCalled();
    expect(responds()).toEqual([]);
    expect(radios()[0]?.getAttribute("aria-checked")).toBe("true");
  });

  it("its page and picks survive the timeline streaming meanwhile", async () => {
    const w = world("question");
    mount(w);
    fireEvent.click(radios()[1] as HTMLElement);
    fireEvent.click(screen.getByTestId("thread-question-next"));
    expect(q().textContent).toContain("2 of 2");
    fireEvent.click(radios()[0] as HTMLElement);
    // A streamed reply grows item by item meanwhile (new log objects each time).
    const stream = { ...base, id: "s1", ordinal: 99, kind: "text" as const, streaming: true, text: "Meanwhile, the subagent " };
    for (const part of ["found ", "two ", "more ", "call sites."]) {
      stream.text += part;
      act(() => {
        publish({ items: [...w.items, { ...stream }], pending: w.pending });
      });
    }
    expect(useThreadStore.getState().logs["s-r1"]?.byId.s1).toMatchObject({ text: "Meanwhile, the subagent found two more call sites." });
    expect(q().textContent).toContain("2 of 2");
    expect(radios()[0]?.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByTestId("thread-question-back"));
    expect(radios()[1]?.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByTestId("thread-question-next"));
    fireEvent.click(screen.getByTestId("thread-question-next"));
    await waitFor(() => {
      expect(responds()).toHaveLength(1);
    });
    expect(Object.values(JSON.parse(responds()[0]?.answer ?? "{}") as Record<string, string>)).toEqual(["Push to a new branch", "Yes"]);
  });
});

/**
 * A worker's question this thread passed up to the user: it docks where the thread's own
 * questions do, titled with the worker's name, and the answer runs thread.respond on this
 * thread with its request id (the daemon sends it to the worker).
 */
describe("a passed-up question", () => {
  const ASKED = "Should the body of a collapsed pane also drag, or only the gutters?";
  function passedUp(threadAsk: boolean): World {
    ord = 0;
    const input = JSON.stringify({ questions: [{ question: ASKED, header: "", multiSelect: false, options: threadAsk ? [] : [{ label: "Only the gutters", description: "" }, { label: "The body too", description: "" }] }] });
    const item = question("q-pu", { requestId: "pu-1", inputJson: input, passedUp: { threadId: "s-w", name: "Resize", threadAsk, assuming: threadAsk ? "only the gutters" : "", byApp: false } });
    return { items: [text("t0", "Three workers are running."), item], pending: [{ requestId: "pu-1", itemId: item.id, question: true, toolName: "AskUserQuestion", summary: `From Resize: ${ASKED}`, fromThreadId: "s-w" }] };
  }

  it("a thread ask: the worker's name, the line with its assumption, and Other's answer sent as this thread's respond", async () => {
    useThreadsStore.setState((s) => ({ byId: { ...s.byId, "s-w": thread("s-w", { name: "Resize across collapsed panes", createdBy: "s-r1" }) } }));
    mount(passedUp(true));
    expect(q().querySelector(".pend-h")?.textContent).toBe(ASKED);
    expect(q().getAttribute("aria-label")).toBe("Question from Resize across collapsed panes");
    expect(screen.getByTestId("thread-question-passed-up").textContent).toBe("Resize across collapsed panes asks. Passed up by this thread. Until you answer, it assumes: only the gutters.");
    fireEvent.click(screen.getByTestId("thread-question-other"));
    const other = within(q()).getByLabelText("Other answer");
    fireEvent.focus(other);
    fireEvent.change(other, { target: { value: "The body too" } });
    fireEvent.keyDown(other, { key: "Enter" });
    await waitFor(() => {
      expect(responds()).toHaveLength(1);
    });
    const sent = responds()[0];
    expect(sent).toMatchObject({ thread: "s-r1", decision: "allow", request: "pu-1" });
    expect(JSON.parse(sent?.answer ?? "{}")).toEqual({ [ASKED]: "The body too" });
  });

  it("a question tool's prompt: options as usual, only the passed-up line; Skip denies it", async () => {
    mount(passedUp(false));
    expect(q().querySelector(".pend-h")?.textContent).toBe(ASKED);
    expect(screen.getByTestId("thread-question-passed-up").textContent).toBe("Resize asks. Passed up by this thread.");
    expect(within(q()).getAllByRole("radio")).toHaveLength(3);
    fireEvent.click(screen.getByTestId("thread-question-skip"));
    await waitFor(() => {
      expect(responds()).toHaveLength(1);
    });
    expect(responds()[0]).toMatchObject({ thread: "s-r1", decision: "deny", request: "pu-1" });
  });

  it("the thread's own question keeps Claude's title and no line", () => {
    mount(world("question"));
    expect(q().querySelector(".pend-h")?.textContent).toContain(QUESTIONS.questions[0]?.question);
    expect(screen.queryByTestId("thread-question-passed-up")).toBeNull();
  });
});

/**
 * A worker's permission prompt passed up to this thread: it docks as the worker's own prompt
 * does, with the same choices, a line naming the worker and who passed it up, the worker's
 * paths and mode; each choice runs thread.respond on this thread with its request id (the
 * daemon sends it to the worker).
 */
describe("a passed-up permission prompt", () => {
  function passedUp(byApp: boolean): World {
    ord = 0;
    const item = perm("p-pu", { requestId: "pu-9", toolName: "Bash", displayName: "Bash", inputJson: JSON.stringify({ command: PUSH }), suggestionsJson: PUSH_RULES,
      passedUp: { threadId: "s-w", name: "Push", threadAsk: false, assuming: "", byApp } });
    return { items: [text("t0", "Three workers are running."), item], pending: [{ requestId: "pu-9", itemId: item.id, question: false, toolName: "Bash", summary: `From Push: Bash ${PUSH}`, fromThreadId: "s-w" }] };
  }
  const worker = () => {
    useThreadsStore.setState((s) => ({ byId: { ...s.byId, "s-w": thread("s-w", { name: "Push the badge fix", createdBy: "s-r1", permissionMode: "supervised" }) } }));
  };

  it("passed up by the app: the command, the worker's line, its mode's hint, and the worker's three choices", () => {
    worker();
    mount(passedUp(true));
    expect(prompt().textContent).toContain("Allow Claude to run this command?");
    expect(prompt().textContent).toContain(PUSH);
    expect(screen.getByTestId("thread-permission-passed-up").textContent).toBe("Push the badge fix asks. Passed up by the app: this thread did not answer it.");
    expect(screen.queryByTestId("thread-permission-hint")?.textContent ?? "").not.toBe("Accept Edits asks before commands");
    expect(screen.getByTestId("thread-permission-allow")).toBeTruthy();
    expect(screen.getByTestId("thread-permission-allow-session")).toBeTruthy();
    expect(screen.getByTestId("thread-permission-deny")).toBeTruthy();
  });

  it.each([
    ["Allow", "thread-permission-allow", "allow"],
    ["Allow for session", "thread-permission-allow-session", "allow-session"],
  ] as const)("%s runs thread.respond on this thread with the pass-up's request id", async (_n, testId, decision) => {
    worker();
    mount(passedUp(false));
    expect(screen.getByTestId("thread-permission-passed-up").textContent).toBe("Push the badge fix asks. Passed up by this thread.");
    fireEvent.click(screen.getByTestId(testId));
    if (decision === "allow-session") {
      expect(screen.getByTestId("thread-session-title").textContent).toContain("Push the badge fix");
      fireEvent.click(screen.getByTestId("thread-session-confirm"));
    }
    await waitFor(() => {
      expect(responds()).toHaveLength(1);
    });
    expect(responds()[0]).toMatchObject({ thread: "s-r1", request: "pu-9", decision });
  });

  it("Deny with a reason goes the same way", async () => {
    mount(passedUp(true));
    // The worker is not in the store (removed meanwhile): the name it had when passed up.
    expect(screen.getByTestId("thread-permission-passed-up").textContent).toBe("Push asks. Passed up by the app: this thread did not answer it.");
    fireEvent.click(screen.getByTestId("thread-permission-deny"));
    flushFrames();
    fireEvent.change(screen.getByTestId("thread-deny-reason"), { target: { value: "not before review" } });
    fireEvent.click(screen.getByTestId("thread-deny-submit"));
    await waitFor(() => {
      expect(responds()).toHaveLength(1);
    });
    expect(responds()[0]).toMatchObject({ thread: "s-r1", request: "pu-9", decision: "deny", message: "not before review" });
  });

  it("the thread's own prompt has no line", () => {
    mount(world("permission"));
    expect(screen.queryByTestId("thread-permission-passed-up")).toBeNull();
  });
});

describe("a request of the app's own", () => {
  const APP = { action: "terminal.new", summary: "Run brew install jq", note: "Runs in ~/src/code-foundry, in a terminal of its own. The thread gets its output when it ends.", allowLabel: "Run once", denyLabel: "Deny", danger: false, inThread: true };
  function appAsk(over: Partial<ThreadRequestView> = {}): World {
    ord = 0;
    const item = perm("p-rq", { requestId: "rq-1", toolName: "code-foundry", displayName: "Code Foundry", title: "Run this command outside the sandbox?",
      description: "The release script needs jq.", inputJson: JSON.stringify({ command: "brew install jq" }), app: APP, ...over });
    return { items: [text("t0", "Ready."), item], pending: [{ requestId: "rq-1", itemId: item.id, question: false, toolName: "code-foundry", summary: "Run brew install jq" }] };
  }

  it("the exact command, the thread's reason and where it runs; no mode hint; Deny…, Allow in this thread… and Run once, the last filled", () => {
    mount(appAsk());
    expect(prompt().textContent).toContain("Run this command outside the sandbox?");
    expect(prompt().textContent).toContain("brew install jq");
    expect(screen.getByTestId("thread-request-reason").textContent).toBe("The release script needs jq.");
    expect(screen.getByTestId("thread-request-note").textContent).toBe(APP.note);
    expect(screen.queryByTestId("thread-permission-hint")).toBeNull();
    expect(screen.getByTestId("thread-permission-deny").textContent).toBe("Deny…");
    expect(screen.getByTestId("thread-permission-allow-session").textContent).toBe("Allow in this thread…");
    expect(screen.getByTestId("thread-permission-allow").textContent).toBe("Run once");
    expect(screen.getByTestId("thread-permission-allow").className).toContain("primary");
    // Nobody is named as the asker: not the app beside the title.
    expect(prompt().textContent).not.toContain("Code Foundry");
  });

  it("Allow in this thread is a step to confirm: it says what it allows, and Enter sends it", async () => {
    mount(appAsk());
    fireEvent.keyDown(prompt(), { key: "2" });
    expect(responds()).toHaveLength(0);
    expect(screen.getByTestId("thread-session-title").textContent).toBe("Allow this until the thread is archived?");
    expect(screen.getByTestId("thread-session-scope").textContent).toBe("This thread can then do exactly this again here without asking. Anything else still asks.");
    // The command stays under it; what the first question said about it does not come again.
    expect(prompt().textContent).toContain("brew install jq");
    expect(screen.queryByTestId("thread-request-note")).toBeNull();
    fireEvent.keyDown(prompt(), { key: "Enter" });
    await waitFor(() => {
      expect(responds()).toHaveLength(1);
    });
    expect(responds()[0]).toMatchObject({ thread: "s-r1", request: "rq-1", decision: "allow-session" });
  });

  it("without it: no 2, and its own words on the buttons, the yes as a warning", () => {
    mount(appAsk({ app: { ...APP, inThread: false, danger: true, allowLabel: "Remove project", denyLabel: "Keep it" } }));
    expect(screen.queryByTestId("thread-permission-allow-session")).toBeNull();
    fireEvent.keyDown(prompt(), { key: "2" });
    expect(screen.queryByTestId("thread-session-scope")).toBeNull();
    expect(screen.getByTestId("thread-permission-deny").textContent).toBe("Keep it…");
    expect(screen.getByTestId("thread-permission-allow").textContent).toBe("Remove project");
    expect(screen.getByTestId("thread-permission-allow").className).toContain("danger");
  });

  it("to read a terminal: the terminal, its command and last lines; Allow once; in this thread it may follow it", () => {
    const terminal = { name: "zsh", folder: "~/src/code-foundry", command: "make release", tail: ["building", "release: tag v1.0.0 already exists"] };
    mount(appAsk({ title: "Let this thread read your terminal?", description: "To see why the release failed.", inputJson: "{}",
      app: { ...APP, action: "terminal.text", note: "It gets the text once: 212 lines, up to where the terminal is when you allow it.", allowLabel: "Allow once", terminal } }));
    expect(prompt().textContent).toContain("Let this thread read your terminal?");
    expect(screen.getByTestId("thread-request-terminal").textContent).toBe("zsh · ~/src/code-foundry$ make releasebuildingrelease: tag v1.0.0 already exists");
    expect(screen.getByTestId("thread-permission-allow").textContent).toBe("Allow once");
    fireEvent.keyDown(prompt(), { key: "2" });
    expect(screen.getByTestId("thread-session-title").textContent).toBe("Let this thread read this terminal until it is archived?");
    expect(screen.getByTestId("thread-session-scope").textContent).toContain("follow it");
    expect(screen.getByTestId("thread-request-terminal")).toBeTruthy();
  });

  it("text that is not a command, as it is: the whole prompt of a thread it would start, no prompt sign", () => {
    const told = "Fix the flaky resize test.\nRun it ten times.\nThen open a pull request.\nSay what raced.";
    mount(appAsk({ title: "Start a thread in Auto?", inputJson: JSON.stringify({ text: told }),
      app: { ...APP, action: "thread.new", note: "It runs in code-foundry, in a new worktree on a new branch.", allowLabel: "Start thread", inThread: false } }));
    const box = prompt().querySelector(".cmdbox");
    expect(box?.getAttribute("data-kind")).toBe("text");
    expect(box?.textContent).toBe(told);
    expect(box?.querySelector("[class^=sh-]")).toBeNull();
    expect(prompt().textContent).not.toContain("4 lines");
    expect(screen.getByTestId("thread-request-note").textContent).toBe("It runs in code-foundry, in a new worktree on a new branch.");
  });

  it("a worker's, on its lead: the worker asks, and nobody passed it up", () => {
    useThreadsStore.setState((s) => ({ byId: { ...s.byId, "s-w": thread("s-w", { name: "Builder", createdBy: "s-r1" }) } }));
    mount(appAsk({ passedUp: { threadId: "s-w", name: "Builder", threadAsk: false, assuming: "", byApp: true } }));
    expect(screen.getByTestId("thread-permission-passed-up").textContent).toBe("Builder asks.");
    fireEvent.keyDown(prompt(), { key: "2" });
    expect(screen.getByTestId("thread-session-title").textContent).toBe("Allow this until Builder is archived?");
    expect(screen.getByTestId("thread-session-scope").textContent).toContain("Builder can then do exactly this again");
  });
});
