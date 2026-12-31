import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadItemView, ThreadPendingView, ThreadRequestView } from "@/api/thread";

// The verbs the card runs (thread.respond through stores/threadActions).
const runs: { name: string; args: Record<string, string> }[] = [];
const runCommandForResult = vi.hoisted(() => vi.fn());
vi.mock("@/stores/commands", async (orig) => ({ ...(await orig<typeof import("@/stores/commands")>()), runCommandForResult }));
// The card's one read without a Watch (two ListItems pages).
const readAskItems = vi.hoisted(() => vi.fn());
vi.mock("@/api/threadSearch", async (orig) => ({ ...(await orig<typeof import("@/api/threadSearch")>()), readAskItems }));

const { NeedsCardBody, NeedsHoverCard } = await import("./NeedsCard");
const { CF, FIX, thread } = await import("@/test/projectsWorld");
const { useThreadStore } = await import("@/stores/thread");
const { useThreadsStore } = await import("@/stores/threads");
const { useProjectsStore } = await import("@/stores/projects");
const { HOME, useUiStore } = await import("@/stores/ui");
const { closeNeedsPopup, openNeedsPopup, requestOpen, resetNeeds, useNeedsStore } = await import("@/stores/needs");

/**
 * The Needs-you hover card: what it shows per kind of ask, that a question is never answered in
 * it, which verb each button runs, and the popup shutting it until its anchor is hovered again.
 * The pointer path into it is e2e's (shell-needs.spec.ts).
 */

const LONG = [
  "gh api graphql -f query='",
  "  query($owner: String!, $name: String!) {",
  "    repository(owner: $owner, name: $name) { pullRequests(states: OPEN, first: 50) { nodes { number headRefOid } } }",
  "  }' -F owner=me -F name=code-foundry | jq '.data' > /tmp/pr-heads.json",
].join("\n");

const QUESTION = {
  questions: [
    {
      question: "Which part of the renderer should I port first?",
      header: "Order",
      multiSelect: false,
      options: [
        { label: "The cell grid", description: "Everything draws on it" },
        { label: "The cursor", description: "" },
      ],
    },
  ],
};

const base = { parentToolUseId: "", createdAtMs: 1, updatedAtMs: 1, streaming: false };

function request(over: Partial<ThreadRequestView>): ThreadRequestView {
  return { requestId: "", toolName: "", displayName: "", title: "", description: "", toolUseId: "", agentId: "", blockedPath: "", decisionReason: "", inputJson: "", suggestionsJson: "", state: "pending", decision: "", message: "", answers: {}, ...over };
}

const permItem = (r: Partial<ThreadRequestView>): ThreadItemView => ({ ...base, id: "perm-1", ordinal: 9, kind: "permission", request: request(r) });
const questionItem = (r: Partial<ThreadRequestView>): ThreadItemView => ({ ...base, id: "q-1", ordinal: 9, kind: "question", request: request({ toolName: "AskUserQuestion", ...r }) });
const text = (id: string, ordinal: number, t: string): ThreadItemView => ({ ...base, id, ordinal, kind: "text", text: t });

const PERM: ThreadPendingView = { requestId: "req-1", itemId: "perm-1", question: false, toolName: "Bash", summary: "Bash gh api graphql -f query='" };
const ASK: ThreadPendingView = { requestId: "req-q", itemId: "q-1", question: true, toolName: "AskUserQuestion", summary: QUESTION.questions[0]?.question ?? "" };

/** A thread waiting on `pending`, its items known only to the daemon (no Watch). */
function waiting(id: string, pending: ThreadPendingView, items: ThreadItemView[], o: Parameters<typeof thread>[1] = {}): void {
  useThreadsStore.setState((s) => ({
    byId: { ...s.byId, [id]: thread(id, { name: "Fix stale PR badge", status: "attention", statusReason: pending.question ? "question: x" : "permission: x", state: "connected", ...o }) },
    order: [...s.order, id],
    loaded: true,
  }));
  useThreadStore.setState((s) => ({ pending: { ...s.pending, [id]: { threadId: id, seq: 1, pending: [pending] } } }));
  readAskItems.mockImplementation((tid: string, itemId: string) =>
    Promise.resolve(tid === id ? { ask: items.find((it) => it.id === itemId) ?? null, replies: items.filter((it) => it.kind === "text") } : { ask: null, replies: [] }),
  );
}

beforeEach(() => {
  runs.length = 0;
  runCommandForResult.mockImplementation((name: string, args: Record<string, string>) => {
    runs.push({ name, args });
    return Promise.resolve({ message: "", resultJson: "{}" });
  });
  resetNeeds();
  useThreadsStore.setState({ byId: {}, order: [], loaded: true });
  useThreadStore.setState({ logs: {}, pending: {}, synced: {}, answering: {}, drafts: {} });
  useProjectsStore.setState({ byId: { "repo-cf": { id: "repo-cf", name: "code-foundry", git: true, githubSlug: "", remotes: [], worktrees: [] } } as never, order: ["repo-cf"] });
  useUiStore.setState({ selection: HOME });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the hover card's contents", () => {
  it("a long command shows its line count, an excerpt and the preceding message, with review only", async () => {
    waiting("s-1", PERM, [text("t-1", 3, "The poller skipped PRs.\n\nThe fingerprint now includes the **head SHA**."), permItem({ requestId: "req-1", toolName: "Bash", displayName: "Bash", inputJson: JSON.stringify({ command: LONG }) })]);
    render(<NeedsCardBody threadId="s-1" anchor="sidebar:s-1" />);
    const body = screen.getByTestId("needs-card-body");
    expect(body.getAttribute("data-ask")).toBe("permission");
    await waitFor(() => {
      expect(screen.getByTestId("needs-card-target").getAttribute("data-kind")).toBe("command");
    });
    expect(body.textContent).toContain("Allow Claude to run this command?");
    expect(screen.getByTestId("needs-card-tool").textContent).toBe("Bash · 4 lines");
    expect(screen.getByTestId("needs-card-target").textContent).toBe(`$ ${LONG.split("\n").slice(0, 3).join("\n")}… 1 more line`);
    // The project muted on its own line, the thread's name under it: no dot between them.
    expect(screen.getByTestId("needs-card-place").textContent).toBe("code-foundry");
    expect(screen.getByTestId("needs-card-name").textContent).toBe("Fix stale PR badge");
    expect(screen.getByTestId("needs-card-thread").textContent).not.toContain("·");
    expect(screen.getByTestId("needs-card-context").textContent).toBe("“The fingerprint now includes the head SHA.”");
    expect(within(body).getAllByRole("button").map((b) => b.textContent)).toEqual(["Go to thread", "Review full command"]);
    expect(readAskItems).toHaveBeenCalledWith("s-1", "perm-1");
  });

  it("a file: its path relative to the thread's checkout", async () => {
    waiting("s-1", { ...PERM, toolName: "Write", summary: "Write notes.md" }, [permItem({ requestId: "req-1", toolName: "Write", displayName: "Write", inputJson: JSON.stringify({ file_path: `${CF}/docs/notes.md`, content: "x" }) })]);
    render(<NeedsCardBody threadId="s-1" anchor="sidebar:s-1" />);
    await waitFor(() => {
      expect(screen.getByTestId("needs-card-target").textContent).toBe("docs/notes.md");
    });
    expect(screen.getByTestId("needs-card-body").textContent).toContain("Allow Claude to write docs/notes.md?");
  });

  it("an edit or write shows the change and requires review", async () => {
    const input = { file_path: `${CF}/src/app.ts`, old_string: "const a = 1;\n", new_string: "const a = 2;\nconst b = 3;\n" };
    waiting("s-1", { ...PERM, toolName: "Edit", summary: "Edit app.ts" }, [permItem({ requestId: "req-1", toolName: "Edit", displayName: "Edit", inputJson: JSON.stringify(input) })]);
    render(<NeedsCardBody threadId="s-1" anchor="sidebar:s-1" />);
    const diff = await screen.findByTestId("thread-permission-diff");
    expect(diff.textContent).toContain("Hide the change+2−1");
    expect(within(diff).getByTestId("thread-diff").querySelector("diffs-container")).not.toBeNull();
    expect(screen.queryByTestId("needs-card-allow")).toBeNull();
  });

  it("a thread whose Watch is open: the ask from its log, nothing read", () => {
    waiting("s-1", PERM, []);
    const item = permItem({ requestId: "req-1", toolName: "Bash", displayName: "Bash", inputJson: JSON.stringify({ command: "make check" }) });
    useThreadStore.setState({
      logs: { "s-1": { seq: 1, byId: { [item.id]: item, "t-1": text("t-1", 2, "Running the suite now.") }, order: ["t-1", item.id], pending: [PERM], mcp: null, commands: [], agents: [] } },
      synced: { "s-1": true },
    });
    render(<NeedsCardBody threadId="s-1" anchor="sidebar:s-1" />);
    expect(screen.getByTestId("needs-card-target").textContent).toBe("$ make check");
    expect(screen.getByTestId("needs-card-context").textContent).toBe("“Running the suite now.”");
    expect(readAskItems).not.toHaveBeenCalled();
  });

  it("a request of the app's: its reason and where it runs in place of the last line Claude wrote, and no Allow here", () => {
    const pending: ThreadPendingView = { requestId: "rq-1", itemId: "perm-1", question: false, toolName: "code-foundry", summary: "Worker asks: Run brew install jq", fromThreadId: "s-w" };
    waiting("s-1", pending, []);
    const item = permItem({ requestId: "rq-1", toolName: "code-foundry", displayName: "Code Foundry", title: "Run this command outside the sandbox?", description: "The release script needs jq.",
      inputJson: JSON.stringify({ command: "brew install jq" }), passedUp: { threadId: "s-w", name: "Worker", threadAsk: false, assuming: "", byApp: true },
      app: { action: "terminal.new", summary: "Run brew install jq", note: "Runs in ~, in a terminal of its own.", allowLabel: "Run once", denyLabel: "Deny", danger: false, inThread: true } });
    useThreadStore.setState({
      logs: { "s-1": { seq: 1, byId: { [item.id]: item, "t-1": text("t-1", 2, "Ready.") }, order: ["t-1", item.id], pending: [pending], mcp: null, commands: [], agents: [] } },
      synced: { "s-1": true },
    });
    render(<NeedsCardBody threadId="s-1" anchor="sidebar:s-1" />);
    expect(screen.getByTestId("needs-card-target").textContent).toBe("$ brew install jq");
    expect(screen.getByTestId("needs-card-passed-up").textContent).toBe("Worker asks.");
    expect(screen.getByTestId("thread-request-reason").textContent).toBe("The release script needs jq.");
    expect(screen.getByTestId("thread-request-note").textContent).toBe("Runs in ~, in a terminal of its own.");
    expect(screen.queryByTestId("needs-card-context")).toBeNull();
    expect(screen.queryByTestId("needs-card-allow")).toBeNull();
  });

  it("text of the app's that is not a command: its start as it is, and how much more there is", () => {
    const pending: ThreadPendingView = { requestId: "rq-1", itemId: "perm-1", question: false, toolName: "code-foundry", summary: "Start a thread in Auto" };
    waiting("s-1", pending, []);
    const item = permItem({ requestId: "rq-1", toolName: "code-foundry", displayName: "Code Foundry", title: "Start a thread in Auto?", description: "",
      inputJson: JSON.stringify({ text: "Fix the flaky test.\nRun it ten times.\nOpen a pull request.\nSay what raced.\nThen stop." }),
      app: { action: "thread.new", summary: "Start a thread in Auto", note: "It runs in code-foundry.", allowLabel: "Start thread", denyLabel: "Deny", danger: false, inThread: false } });
    useThreadStore.setState({
      logs: { "s-1": { seq: 1, byId: { [item.id]: item }, order: [item.id], pending: [pending], mcp: null, commands: [], agents: [] } },
      synced: { "s-1": true },
    });
    render(<NeedsCardBody threadId="s-1" anchor="sidebar:s-1" />);
    expect(screen.getByTestId("needs-card-target").getAttribute("data-kind")).toBe("text");
    expect(screen.getByTestId("needs-card-target").textContent).toBe("Fix the flaky test.\nRun it ten times.\nOpen a pull request.… 2 more lines");
  });

  it("a question: the question and its options as text, never an answer control; it offers the popup and the thread", async () => {
    waiting("s-2", ASK, [questionItem({ requestId: "req-q", inputJson: JSON.stringify(QUESTION) })]);
    render(<NeedsCardBody threadId="s-2" anchor="sidebar:s-2" />);
    await waitFor(() => {
      expect(screen.getByTestId("needs-card-question").textContent).toContain("The cell grid · The cursor");
    });
    const body = screen.getByTestId("needs-card-body");
    expect(body.getAttribute("data-ask")).toBe("question");
    expect(body.textContent).toContain("Claude has a question");
    expect(screen.getByTestId("needs-card-question").textContent).toContain("Which part of the renderer should I port first?");
    expect(within(body).queryAllByRole("radio")).toHaveLength(0);
    expect(within(body).queryAllByRole("checkbox")).toHaveLength(0);
    expect(body.querySelector("input, textarea")).toBeNull();
    // One question: "question"; only the main button is filled, and none has an icon.
    expect(within(body).getAllByRole("button").map((b) => [b.textContent, b.className.includes("primary")])).toEqual([["Go to thread", false], ["Answer question", true]]);
    expect(body.querySelector(".acts svg")).toBeNull();
  });

  it("two questions: Answer questions", async () => {
    const two = { questions: [...QUESTION.questions, { question: "Which branch?", header: "", multiSelect: false, options: [] }] };
    waiting("s-2", ASK, [questionItem({ requestId: "req-q", inputJson: JSON.stringify(two) })]);
    render(<NeedsCardBody threadId="s-2" anchor="sidebar:s-2" />);
    await waitFor(() => {
      expect(screen.getAllByTestId("needs-card-question")).toHaveLength(2);
    });
    expect(screen.getByTestId("needs-card-open").textContent).toBe("Answer questions");
  });

  it("a worker's question passed up: titled with the worker's name, a line saying it was passed up and what the worker assumes", async () => {
    const PASSED: ThreadPendingView = { requestId: "pu-1", itemId: "q-1", question: true, toolName: "AskUserQuestion", summary: "From Resize: Should the body drag too?", fromThreadId: "s-w" };
    const input = JSON.stringify({ questions: [{ question: "Should the body drag too?", header: "", multiSelect: false, options: [] }] });
    waiting("s-lead", PASSED, [questionItem({ requestId: "pu-1", inputJson: input, passedUp: { threadId: "s-w", name: "Resize", threadAsk: true, assuming: "only the gutters", byApp: false } })]);
    useThreadsStore.setState((s) => ({ byId: { ...s.byId, "s-w": thread("s-w", { name: "Resize across collapsed panes", createdBy: "s-lead" }) } }));
    render(<NeedsCardBody threadId="s-lead" anchor="sidebar:s-lead" />);
    await waitFor(() => {
      expect(screen.getByTestId("needs-card-passed-up").textContent).toBe("Passed up by this thread. Until you answer, it assumes: only the gutters.");
    });
    const body = screen.getByTestId("needs-card-body");
    expect(body.querySelector(".pend-h")?.textContent).toBe("Resize across collapsed panes has a question");
    expect(screen.getByTestId("needs-card-question").textContent).toContain("Should the body drag too?");
    expect(within(body).getAllByRole("button").map((b) => b.textContent)).toEqual(["Go to thread", "Answer question"]);
  });

  it("a passed-up question-tool prompt: the line says only who passed it up", async () => {
    const PASSED: ThreadPendingView = { ...ASK, requestId: "pu-2", summary: "From Port: Which part?", fromThreadId: "s-w" };
    waiting("s-lead", PASSED, [questionItem({ requestId: "pu-2", inputJson: JSON.stringify(QUESTION), passedUp: { threadId: "s-w", name: "Port", threadAsk: false, assuming: "", byApp: false } })]);
    render(<NeedsCardBody threadId="s-lead" anchor="sidebar:s-lead" />);
    await waitFor(() => {
      expect(screen.getByTestId("needs-card-question").textContent).toContain("The cell grid · The cursor");
    });
    // The worker is not in the store (removed meanwhile): the name it had when passed up.
    expect(screen.getByTestId("needs-card-body").querySelector(".pend-h")?.textContent).toBe("Port has a question");
    expect(screen.getByTestId("needs-card-passed-up").textContent).toBe("Passed up by this thread.");
  });

  it("a worker's permission prompt passed up by the app: its command, a line naming the worker and the app, its paths the worker's; review opens on the lead", async () => {
    const PASSED: ThreadPendingView = { requestId: "pu-3", itemId: "perm-1", question: false, toolName: "Write", summary: "From Docs: Write README.md", fromThreadId: "s-w" };
    waiting("s-lead", PASSED, [permItem({ requestId: "pu-3", toolName: "Write", displayName: "Write", inputJson: JSON.stringify({ file_path: `${FIX}/README.md`, content: "hi" }),
      passedUp: { threadId: "s-w", name: "Docs", threadAsk: false, assuming: "", byApp: true } })]);
    useThreadsStore.setState((s) => ({ byId: { ...s.byId, "s-w": thread("s-w", { name: "Document the resize", createdBy: "s-lead", worktreePath: FIX }) } }));
    render(<NeedsCardBody threadId="s-lead" anchor="sidebar:s-lead" />);
    await screen.findByTestId("needs-card-passed-up");
    expect(screen.getByTestId("needs-card-passed-up").textContent).toBe("Document the resize asks. Passed up by the app: this thread did not answer it.");
    expect(screen.getByTestId("needs-card-body").getAttribute("data-ask")).toBe("permission");
    expect(screen.getByTestId("needs-card-target").textContent).toBe("README.md");
    fireEvent.click(screen.getByTestId("needs-card-open"));
    expect(useNeedsStore.getState()).toMatchObject({ popup: "s-lead", popupRequest: "pu-3" });
    expect(runs).toEqual([]);
  });

  it("more than one open request: the oldest, and how many more", async () => {
    waiting("s-1", PERM, [permItem({ requestId: "req-1", toolName: "Bash", inputJson: JSON.stringify({ command: "ls" }) })]);
    useThreadStore.setState((s) => ({ pending: { ...s.pending, "s-1": { threadId: "s-1", seq: 2, pending: [PERM, { ...PERM, requestId: "req-2", itemId: "perm-2" }] } } }));
    render(<NeedsCardBody threadId="s-1" anchor="sidebar:s-1" />);
    expect(await screen.findByTestId("needs-card-more")).toHaveProperty("textContent", "+1 more");
  });
});

describe("the permission's states: Allow and Deny only with the whole request on screen", () => {
  const buttons = () => within(screen.getByTestId("needs-card-body")).getAllByRole("button").map((b) => b.textContent);
  const state = () => screen.getByTestId("needs-card-body").getAttribute("data-ask-state");

  it("loading: a quiet line, no command, no Allow or Deny", () => {
    waiting("s-1", PERM, []);
    readAskItems.mockReturnValue(new Promise(() => undefined));
    render(<NeedsCardBody threadId="s-1" anchor="sidebar:s-1" />);
    expect(state()).toBe("loading");
    expect(screen.getByTestId("needs-card-loading").textContent).toBe("Reading the request…");
    expect(screen.queryByTestId("needs-card-target")).toBeNull();
    expect(screen.queryByTestId("needs-card-allow")).toBeNull();
    expect(screen.queryByTestId("needs-card-deny")).toBeNull();
    expect(buttons()).toEqual(["Go to thread", "Open…"]);
  });

  it("failed: the summary and why, with Open… and Go to thread only; the next open reads again", async () => {
    waiting("s-1", PERM, []);
    readAskItems.mockRejectedValueOnce(new Error("unavailable"));
    const { unmount } = render(<NeedsCardBody threadId="s-1" anchor="sidebar:s-1" />);
    await waitFor(() => {
      expect(state()).toBe("failed");
    });
    expect(screen.getByTestId("needs-card-target").textContent).toBe(PERM.summary);
    expect(screen.getByTestId("needs-card-target").getAttribute("data-kind")).toBe("summary");
    expect(screen.getByTestId("needs-card-unavailable").textContent).toBe("The full request could not be read. Open it to see it whole.");
    expect(buttons()).toEqual(["Go to thread", "Open…"]);
    expect(readAskItems).toHaveBeenCalledTimes(1);
    unmount();
    // The next open: read again, and this time it lands.
    const item = permItem({ requestId: "req-1", toolName: "Bash", displayName: "Bash", inputJson: JSON.stringify({ command: "make check" }) });
    readAskItems.mockResolvedValueOnce({ ask: item, replies: [] });
    render(<NeedsCardBody threadId="s-1" anchor="sidebar:s-1" />);
    expect(readAskItems).toHaveBeenCalledTimes(2);
    await waitFor(() => {
      expect(state()).toBe("known");
    });
    expect(screen.getByTestId("needs-card-target").textContent).toBe("$ make check");
    expect(buttons()).toEqual(["Go to thread", "Review…", "Deny…", "Allow once"]);
  });

  it("not found (not among the thread's last tool items, or another request's item): the summary, Open… and Go to thread only", async () => {
    waiting("s-1", PERM, []);
    render(<NeedsCardBody threadId="s-1" anchor="sidebar:s-1" />);
    await waitFor(() => {
      expect(state()).toBe("notfound");
    });
    expect(screen.getByTestId("needs-card-unavailable").textContent).toBe("The full request is not among the thread's latest items. Open it to see it whole.");
    expect(buttons()).toEqual(["Go to thread", "Open…"]);
    cleanup();
    resetNeeds();
    // The item under that id answers another request: not this one's command.
    waiting("s-1", PERM, [permItem({ requestId: "req-other", toolName: "Bash", inputJson: JSON.stringify({ command: "rm -rf build" }) })]);
    render(<NeedsCardBody threadId="s-1" anchor="sidebar:s-1" />);
    await waitFor(() => {
      expect(state()).toBe("notfound");
    });
    expect(screen.getByTestId("needs-card-body").textContent).not.toContain("rm -rf build");
    expect(screen.queryByTestId("needs-card-allow")).toBeNull();
  });

  it("known: Allow once responds immediately, Deny opens the reason step for this request", async () => {
    waiting("s-1", PERM, [permItem({ requestId: "req-1", toolName: "Bash", inputJson: JSON.stringify({ command: "ls" }) })]);
    const { unmount } = render(<NeedsCardBody threadId="s-1" anchor="sidebar:s-1" />);
    const allow = await screen.findByTestId("needs-card-allow");
    expect(state()).toBe("known");
    fireEvent.click(allow);
    await waitFor(() => {
      expect(runs).toEqual([{ name: "thread.respond", args: { thread: "s-1", request: "req-1", decision: "allow" } }]);
    });
    expect(useNeedsStore.getState().dismissed).toBe("sidebar:s-1");
    unmount();
    runs.length = 0;
    useThreadStore.setState({ answering: {} });
    render(<NeedsCardBody threadId="s-1" anchor="sidebar:s-1" />);
    fireEvent.click(await screen.findByTestId("needs-card-deny"));
    expect(runs).toEqual([]);
    expect(useNeedsStore.getState()).toMatchObject({ popup: "s-1", popupRequest: "req-1" });
    expect(useThreadStore.getState().drafts["s-1"]?.["req-1"]?.editing).toBe(true);
  });
});

describe("the oldest request changing while the card is open", () => {
  const A: ThreadPendingView = { requestId: "req-a", itemId: "perm-a", question: false, toolName: "Bash", summary: "Bash make check" };
  const B: ThreadPendingView = { requestId: "req-b", itemId: "perm-b", question: false, toolName: "Bash", summary: "Bash git push --force" };
  const itemA: ThreadItemView = { ...base, id: "perm-a", ordinal: 5, kind: "permission", request: request({ requestId: "req-a", toolName: "Bash", inputJson: JSON.stringify({ command: "make check" }) }) };
  const itemB: ThreadItemView = { ...base, id: "perm-b", ordinal: 7, kind: "permission", request: request({ requestId: "req-b", toolName: "Bash", inputJson: JSON.stringify({ command: "git push --force" }) }) };
  const setPending = (...ps: ThreadPendingView[]) => {
    act(() => {
      useThreadStore.setState((s) => ({ pending: { ...s.pending, "s-1": { threadId: "s-1", seq: 3, pending: ps } } }));
    });
  };

  it("the buttons act on the request whose command is shown: A until it goes, then nothing until B is read, then B", async () => {
    waiting("s-1", A, [itemA]);
    let resolveB: (v: { ask: ThreadItemView; replies: ThreadItemView[] }) => void = () => undefined;
    render(<NeedsCardBody threadId="s-1" anchor="sidebar:s-1" />);
    await waitFor(() => {
      expect(screen.getByTestId("needs-card-target").textContent).toBe("$ make check");
    });
    expect(screen.getByTestId("needs-card-body").getAttribute("data-request-id")).toBe("req-a");

    // A is answered elsewhere: B is the oldest now, its command not read yet. No buttons, not A's command.
    readAskItems.mockImplementationOnce(() => new Promise((r) => (resolveB = r)));
    setPending(B);
    expect(screen.getByTestId("needs-card-body").getAttribute("data-ask-state")).toBe("loading");
    expect(screen.getByTestId("needs-card-body").textContent).not.toContain("make check");
    expect(screen.queryByTestId("needs-card-allow")).toBeNull();

    await act(async () => {
      resolveB({ ask: itemB, replies: [] });
      await Promise.resolve();
    });
    expect(screen.getByTestId("needs-card-target").textContent).toBe("$ git push --force");
    expect(screen.getByTestId("needs-card-body").getAttribute("data-request-id")).toBe("req-b");
    fireEvent.click(screen.getByTestId("needs-card-allow"));
    await waitFor(() => {
      expect(runs).toEqual([{ name: "thread.respond", args: { thread: "s-1", request: "req-b", decision: "allow" } }]);
    });
  });

  it("a new request ahead of the shown one (from the log): Deny opens on the newly displayed request", () => {
    waiting("s-1", B, []);
    useThreadStore.setState({
      logs: { "s-1": { seq: 1, byId: { [itemA.id]: itemA, [itemB.id]: itemB }, order: [itemA.id, itemB.id], pending: [B], mcp: null, commands: [], agents: [] } },
      synced: { "s-1": true },
    });
    render(<NeedsCardBody threadId="s-1" anchor="sidebar:s-1" />);
    expect(screen.getByTestId("needs-card-target").textContent).toBe("$ git push --force");
    act(() => {
      useThreadStore.setState((s) => ({ logs: { "s-1": { ...(s.logs["s-1"] as NonNullable<(typeof s.logs)[string]>), pending: [A, B] } } }));
    });
    expect(screen.getByTestId("needs-card-target").textContent).toBe("$ make check");
    expect(screen.getByTestId("needs-card-body").getAttribute("data-request-id")).toBe("req-a");
    fireEvent.click(screen.getByTestId("needs-card-deny"));
    expect(runs).toEqual([]);
    expect(useNeedsStore.getState()).toMatchObject({ popup: "s-1", popupRequest: "req-a" });
    expect(useThreadStore.getState().drafts["s-1"]?.["req-a"]?.editing).toBe(true);
  });

  it("a click on a request that is no longer open sends nothing", () => {
    waiting("s-1", A, []);
    useThreadStore.setState({ logs: { "s-1": { seq: 1, byId: { [itemA.id]: itemA }, order: [itemA.id], pending: [A], mcp: null, commands: [], agents: [] } }, synced: { "s-1": true } });
    expect(requestOpen("s-1", "req-a")).toBe(true);
    useThreadStore.setState({ answering: { "s-1": { "req-a": true } } });
    expect(requestOpen("s-1", "req-a")).toBe(false);
    useThreadStore.setState({ answering: {}, logs: { "s-1": { seq: 2, byId: { [itemA.id]: itemA }, order: [itemA.id], pending: [], mcp: null, commands: [], agents: [] } } });
    expect(requestOpen("s-1", "req-a")).toBe(false);
  });
});

describe("the hover card's buttons", () => {
  it("Go to thread selects the thread (the selection bridge opens its tab in its space) and runs no answer", () => {
    waiting("s-1", PERM, []);
    render(<NeedsCardBody threadId="s-1" anchor="sidebar:s-1" />);
    fireEvent.click(screen.getByTestId("needs-card-go"));
    expect(useUiStore.getState().selection).toEqual({ kind: "thread", id: "s-1" });
    expect(runs).toEqual([]);
  });

  it("a question's Answer… opens its popup", () => {
    waiting("s-2", ASK, []);
    render(<NeedsCardBody threadId="s-2" anchor="sidebar:s-2" />);
    fireEvent.click(screen.getByTestId("needs-card-open"));
    expect(useNeedsStore.getState().popup).toBe("s-2");
    expect(useNeedsStore.getState().dismissed).toBe("sidebar:s-2");
    expect(runs).toEqual([]);
  });
});

describe("the card around its anchor", () => {
  const hover = async (el: HTMLElement) => {
    fireEvent.pointerEnter(el, { pointerType: "mouse" });
    await act(() => new Promise((r) => setTimeout(r, 260)));
  };
  const leave = async (el: HTMLElement) => {
    fireEvent.pointerLeave(el, { pointerType: "mouse" });
    await act(() => new Promise((r) => setTimeout(r, 260)));
  };

  it("opens on hover; the popup shuts it until the anchor is hovered again", async () => {
    waiting("s-1", PERM, []);
    render(
      <NeedsHoverCard threadId="s-1" anchor="sidebar:s-1">
        <div data-testid="anchor">row</div>
      </NeedsHoverCard>,
    );
    const anchor = screen.getByTestId("anchor");
    await hover(anchor);
    expect(screen.getByTestId("needs-card")).toBeTruthy();
    act(() => {
      openNeedsPopup("s-1", "sidebar:s-1");
    });
    expect(screen.queryByTestId("needs-card")).toBeNull();
    act(() => {
      closeNeedsPopup();
    });
    // Still under the pointer, but not hovered again: shut.
    expect(screen.queryByTestId("needs-card")).toBeNull();
    await leave(anchor);
    await hover(anchor);
    expect(screen.getByTestId("needs-card")).toBeTruthy();
  });

  it("opens without the pointer while the keyboard is on it, and stays shut while disabled", () => {
    waiting("s-1", PERM, []);
    const { rerender } = render(
      <NeedsHoverCard threadId="s-1" anchor="sidebar:s-1" keyboardOpen>
        <div>row</div>
      </NeedsHoverCard>,
    );
    expect(screen.getByTestId("needs-card")).toBeTruthy();
    rerender(
      <NeedsHoverCard threadId="s-1" anchor="sidebar:s-1" keyboardOpen enabled={false}>
        <div>row</div>
      </NeedsHoverCard>,
    );
    expect(screen.queryByTestId("needs-card")).toBeNull();
  });
});

describe("a Needs you line's card", () => {
  const A: ThreadPendingView = { requestId: "req-a", itemId: "perm-a", question: false, toolName: "Bash", summary: "Bash make check" };
  const B: ThreadPendingView = { requestId: "req-b", itemId: "perm-b", question: false, toolName: "Bash", summary: "Bash git push --force" };
  const Q: ThreadPendingView = { ...ASK, itemId: "q-1" };
  const itemA: ThreadItemView = { ...base, id: "perm-a", ordinal: 5, kind: "permission", request: request({ requestId: "req-a", toolName: "Bash", inputJson: JSON.stringify({ command: "make check" }) }) };
  const itemB: ThreadItemView = { ...base, id: "perm-b", ordinal: 7, kind: "permission", request: request({ requestId: "req-b", toolName: "Bash", inputJson: JSON.stringify({ command: "git push --force" }) }) };
  /** s-1 waits on A, B and a question, oldest first; ListItems has every item. */
  const three = () => {
    waiting("s-1", A, [itemA, itemB, questionItem({ requestId: "req-q", inputJson: JSON.stringify(QUESTION) })]);
    useThreadStore.setState((s) => ({ pending: { ...s.pending, "s-1": { threadId: "s-1", seq: 2, pending: [A, B, Q] } } }));
  };

  it("shows its own request, not the oldest, without \"+N more\"; Allow sends that request's id", async () => {
    three();
    render(<NeedsCardBody threadId="s-1" anchor="sidebar:s-1#req-b" requestId="req-b" />);
    await waitFor(() => {
      expect(screen.getByTestId("needs-card-target").textContent).toBe("$ git push --force");
    });
    expect(readAskItems).toHaveBeenCalledWith("s-1", "perm-b");
    expect(screen.getByTestId("needs-card-body").getAttribute("data-request-id")).toBe("req-b");
    expect(screen.queryByTestId("needs-card-more")).toBeNull();
    fireEvent.click(screen.getByTestId("needs-card-allow"));
    await waitFor(() => {
      expect(runs).toEqual([{ name: "thread.respond", args: { thread: "s-1", request: "req-b", decision: "allow" } }]);
    });
  });

  it("a question's line: Answer… opens the popup on that question", () => {
    three();
    render(<NeedsCardBody threadId="s-1" anchor="sidebar:s-1#req-q" requestId="req-q" />);
    expect(screen.getByTestId("needs-card-body").getAttribute("data-ask")).toBe("question");
    fireEvent.click(screen.getByTestId("needs-card-open"));
    expect(useNeedsStore.getState()).toMatchObject({ popup: "s-1", popupRequest: "req-q", dismissed: "sidebar:s-1#req-q" });
  });

  it("the row's card still shows the oldest and \"+2 more\"", async () => {
    three();
    render(<NeedsCardBody threadId="s-1" anchor="sidebar:s-1" />);
    await waitFor(() => {
      expect(screen.getByTestId("needs-card-target").textContent).toBe("$ make check");
    });
    expect(screen.getByTestId("needs-card-more").textContent).toBe("+2 more");
  });

  it("the row's card stays shut while the pointer is on a line or in a line's card, and comes back on the title after the line card's delay", async () => {
    three();
    const { NEEDS_LINE_ZONE } = await import("./NeedsCard");
    render(
      <NeedsHoverCard threadId="s-1" anchor="sidebar:s-1">
        <div data-testid="row">
          <span data-testid="title">title</span>
          <span data-testid="line" {...{ [NEEDS_LINE_ZONE]: "" }}>
            line
          </span>
        </div>
      </NeedsHoverCard>,
    );
    const row = screen.getByTestId("row");
    fireEvent.pointerEnter(row, { pointerType: "mouse" });
    fireEvent.pointerOver(screen.getByTestId("line"));
    await act(() => new Promise((r) => setTimeout(r, 260)));
    expect(screen.queryByTestId("needs-card")).toBeNull();
    // Off the line, it waits out the line card's close delay: never two cards at once.
    fireEvent.pointerOver(screen.getByTestId("title"));
    expect(screen.queryByTestId("needs-card")).toBeNull();
    await act(() => new Promise((r) => setTimeout(r, 260)));
    expect(screen.getByTestId("needs-card").getAttribute("data-anchor")).toBe("sidebar:s-1");
  });

  it("a line's card keeps its presses to itself: the row under it never sees them", async () => {
    three();
    const rowClick = vi.fn();
    render(
      // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- a stand-in for the row
      <div data-testid="row" onClick={rowClick} onPointerDown={rowClick}>
        <NeedsHoverCard threadId="s-1" requestId="req-b" anchor="sidebar:s-1#req-b" keyboardOpen>
          <span>line</span>
        </NeedsHoverCard>
      </div>,
    );
    const card = screen.getByTestId("needs-card");
    expect(card.getAttribute("data-request-id")).toBe("req-b");
    fireEvent.pointerDown(card);
    fireEvent.click(await screen.findByTestId("needs-card-allow"));
    expect(rowClick).not.toHaveBeenCalled();
  });
});
