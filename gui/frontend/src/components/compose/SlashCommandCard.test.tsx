import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useRef, type RefObject } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SkillView } from "@/api/filesystem";
import type { SlashCommandView } from "@/api/slashCommands";
import { skillSourcesKey } from "@/lib/completion";
import { resetBuiltinCommands, useBuiltinCommandsStore } from "@/stores/builtinCommands";
import { useSkillsStore } from "@/stores/skills";
import { CompletionCard } from "./CompletionCard";
import type { CompletionKey, EditorTrigger, PromptEditorHandle } from "./PromptEditor";
import { useCompletion, useSlashSource, type Completion } from "./useCompletion";

/**
 * A thread composer's "/" card (useSlashSource over CompletionCard) with the mock's running
 * s-r1 list (mock/slashCommands.ts) and its disk scan (mock/filesystem.ts: the project's deploy
 * and review, the user's commit). The grouping rule itself: src/lib/completion.test.ts.
 */

const CF = "/Users/dev/src/code-foundry";
const SOURCES = [{ projectId: "repo-cf", path: CF }];
const KEY = skillSourcesKey(SOURCES);

const builtin = (name: string, description: string, argumentHint = "", aliases: string[] = []): SlashCommandView => ({ name, description, argumentHint, aliases, builtin: true });
const skill = (name: string, description: string, aliases: string[] = []): SlashCommandView => ({ name, description, argumentHint: "", aliases, builtin: false });

function running(more = false): SlashCommandView[] {
  const list = [
    skill("deploy", "Ship the current branch to staging. (project)"),
    skill("review", "Review the diff against the base branch. (project)"),
    skill("commit", "Write a commit message and commit."),
    builtin(
      "code-review",
      "Review the current diff, or a PR number/branch/path target, for correctness bugs (plus reuse/simplification/efficiency cleanups where the model's review recipe covers them) at the given effort level.\nWith no level given, it reuses the level you typed last.",
      "[low|medium|high|xhigh|max|ultra] [--fix] [--comment] [<pr#>|<branch>|<path>]",
      ["review"],
    ),
    builtin("compact", "Free up context by summarizing the conversation so far", "<optional custom summarization instructions>"),
    builtin("context", "Show current context usage"),
    skill("pdf", "Use this skill whenever the user wants to do anything with PDF files.", ["anthropic-skills:pdf"]),
  ];
  if (more) list.splice(2, 0, skill("gamma", "A skill written while the thread ran. (project)"));
  return list;
}

const SCANNED: SkillView[] = [
  { name: "deploy", description: "Ship the current branch to staging.", scope: "project", projectId: "repo-cf", path: `${CF}/.claude/skills/deploy/SKILL.md` },
  { name: "review", description: "Review the diff against the base branch.", scope: "project", projectId: "repo-cf", path: `${CF}/.claude/skills/review/SKILL.md` },
  { name: "commit", description: "Write a commit message and commit.", scope: "user", projectId: "", path: "/Users/dev/.claude/skills/commit/SKILL.md" },
];

const MEMBERS = ["repo-cf"];
const SLASH: EditorTrigger = { char: "/", query: "", from: 0, to: 1 };

const insertTag = vi.fn();
const insertText = vi.fn();
/** The card's model at the last render, for its keys. */
const shown: { current: Completion | null } = { current: null };

function Card({ commands, trigger = SLASH, sourcesKey = KEY, members = MEMBERS }: { commands: readonly SlashCommandView[]; trigger?: EditorTrigger; sourcesKey?: string; members?: readonly string[] }) {
  const editorRef = useRef({ insertTag, insertText } as unknown as PromptEditorHandle) as RefObject<PromptEditorHandle | null>;
  const source = useSlashSource(trigger, commands, sourcesKey, members);
  const completion = useCompletion(trigger, () => undefined, source, editorRef);
  // oxlint-disable-next-line react/immutability -- the harness hands the hook result out to the test
  shown.current = completion;
  return <CompletionCard completion={completion} above />;
}

/** Presses a key on the card: whether it took it. */
function press(k: CompletionKey): boolean {
  let handled = false;
  act(() => {
    handled = shown.current?.onKey(k) ?? false;
  });
  return handled;
}

const headings = () => screen.queryAllByTestId("completion-group").map((h) => h.textContent);
const labels = () => screen.getAllByTestId("completion-label").map((l) => l.textContent);
const item = (label: string) => {
  const el = screen.getAllByTestId("completion-item").find((i) => within(i).getByTestId("completion-label").textContent === label);
  if (!el) throw new Error(`no ${label}`);
  return el;
};

beforeEach(() => {
  Element.prototype.scrollIntoView = () => undefined;
  useSkillsStore.setState({ byKey: { [KEY]: { status: "ready", skills: SCANNED } } });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  useSkillsStore.setState({ byKey: {} });
  resetBuiltinCommands();
});

describe("the running thread's / card", () => {
  it("groups its commands: the project's skills first (no heading for one project), User, Skills, Claude Code last", () => {
    render(<Card commands={running()} />);
    expect(screen.getByRole("listbox").getAttribute("aria-label")).toBe("Slash commands");
    expect(headings()).toEqual(["User", "Skills", "Claude Code"]);
    expect(labels()[0]).toBe("/deploy");
    expect(within(item("/compact")).getByTestId("completion-hint").textContent).toBe("<optional custom summarization instructions>");
    // A paragraph-long description shows its first line only.
    expect(item("/code-review").textContent).toContain("at the given effort level.");
    expect(item("/code-review").textContent).not.toContain("reuses the level");
  });

  it("follows the list: none (the process ended) falls back to the disk scan; a skill Claude saw appear goes under Skills", () => {
    const view = render(<Card commands={running()} />);
    expect(headings()).toEqual(["User", "Skills", "Claude Code"]);
    act(() => {
      view.rerender(<Card commands={[]} />);
    });
    expect(headings()).toEqual(["User"]);
    expect(labels()).toEqual(["/deploy", "/review", "/commit"]);
    expect(screen.getByRole("listbox").getAttribute("aria-label")).toBe("Skills");
    act(() => {
      view.rerender(<Card commands={running(true)} />);
    });
    expect(headings()).toEqual(["User", "Skills", "Claude Code"]);
    const skills = screen.getAllByRole("group").find((g) => within(g).queryByTestId("completion-group")?.textContent === "Skills");
    expect(skills?.textContent).toContain("/gamma");
  });
});

describe("the / card before Claude reported a list", () => {
  const BUILTINS = running().filter((c) => c.builtin);

  it("offers the disk scan's skills, then Claude Code's own commands as Claude's list groups them", () => {
    useBuiltinCommandsStore.setState({ commands: BUILTINS });
    render(<Card commands={[]} />);
    expect(screen.getByRole("listbox").getAttribute("aria-label")).toBe("Slash commands");
    expect(headings()).toEqual(["User", "Claude Code"]);
    expect(labels()).toEqual(["/deploy", "/review", "/commit", "/code-review", "/compact", "/context"]);
    expect(within(item("/compact")).getByTestId("completion-hint").textContent).toBe("<optional custom summarization instructions>");
  });

  it("offers the commands alone where the scan found nothing, and the thread's own list once Claude reported one", () => {
    useSkillsStore.setState({ byKey: { [KEY]: { status: "ready", skills: [] } } });
    useBuiltinCommandsStore.setState({ commands: BUILTINS });
    const view = render(<Card commands={[]} />);
    expect(headings()).toEqual(["Claude Code"]);
    expect(labels()).toEqual(["/code-review", "/compact", "/context"]);
    act(() => {
      view.rerender(<Card commands={[skill("pdf", "PDF files."), builtin("context", "Show current context usage")]} />);
    });
    expect(labels()).toEqual(["/pdf", "/context"]);
  });

  it("offers the app's and the plugins' skills under Skills, as text: no tag names their folder", () => {
    const hello: SkillView = { name: "hello", description: "Say hello.", scope: "app", projectId: "", path: "/h/.code-foundry/claude/skills/hello/SKILL.md" };
    useSkillsStore.setState({ byKey: { [KEY]: { status: "ready", skills: [...SCANNED, hello] } } });
    useBuiltinCommandsStore.setState({ commands: BUILTINS });
    render(<Card commands={[]} />);
    expect(headings()).toEqual(["User", "Skills", "Claude Code"]);
    expect(labels()).toEqual(["/deploy", "/review", "/commit", "/hello", "/code-review", "/compact", "/context"]);
    fireEvent.click(item("/hello"));
    expect(insertTag).not.toHaveBeenCalled();
    expect(insertText).toHaveBeenCalledWith({ from: 0, to: 1 }, "/hello");
  });

  it("leaves out a scanned skill named like one of Claude Code's commands: /name runs Claude's", () => {
    useSkillsStore.setState({
      byKey: { [KEY]: { status: "ready", skills: [...SCANNED, { name: "compact", description: "Mine.", scope: "user", projectId: "", path: "/Users/dev/.claude/skills/compact/SKILL.md" }] } },
    });
    useBuiltinCommandsStore.setState({ commands: BUILTINS });
    render(<Card commands={[]} />);
    expect(labels().filter((l) => l === "/compact")).toHaveLength(1);
    expect(item("/compact").textContent).toContain("Free up context");
  });
});

describe("the / card while the project's skills load", () => {
  const BUILTINS = running().filter((c) => c.builtin);
  const REVIEW: EditorTrigger = { char: "/", query: "review", from: 0, to: 7 };
  const loading = () => {
    useSkillsStore.setState({ byKey: { [KEY]: { status: "loading", skills: [] } } });
  };
  const loaded = () => {
    act(() => {
      useSkillsStore.setState({ byKey: { [KEY]: { status: "ready", skills: SCANNED } } });
    });
  };

  it("waits: no rows to pick, Enter neither picks nor sends; the list opens with the project's /review first", () => {
    loading();
    useBuiltinCommandsStore.setState({ commands: BUILTINS });
    render(<Card commands={[]} trigger={REVIEW} />);
    // /code-review answers to "review" too: a pick now would not be the project's skill.
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(press("enter")).toBe(true);
    expect(insertTag).not.toHaveBeenCalled();
    expect(insertText).not.toHaveBeenCalled();
    loaded();
    expect(labels()[0]).toBe("/review");
    expect(press("enter")).toBe(true);
    expect(insertTag).toHaveBeenCalledWith({ from: 0, to: 7 }, { tagKind: "skill", projectId: "repo-cf", name: "review" });
  });

  it("says Searching… once the scan takes long, as a file search does (stores/skills sets slow); Enter there waits for the list too", () => {
    useSkillsStore.setState({ byKey: { [KEY]: { status: "loading", skills: [], slow: true } } });
    useBuiltinCommandsStore.setState({ commands: BUILTINS });
    render(<Card commands={[]} trigger={REVIEW} />);
    expect(screen.getByTestId("completion-searching").textContent).toBe("Searching…");
    // Closing the card here would make the next Enter send "/review" as text.
    expect(press("enter")).toBe(true);
    expect(press("enter")).toBe(true);
    expect(insertTag).not.toHaveBeenCalled();
    expect(insertText).not.toHaveBeenCalled();
    loaded();
    expect(labels()[0]).toBe("/review");
    expect(press("enter")).toBe(true);
    expect(insertTag).toHaveBeenCalledWith({ from: 0, to: 7 }, { tagKind: "skill", projectId: "repo-cf", name: "review" });
  });

  it("a project added to the draft: the list it had stays while the new one is read, Enter and Tab waiting for it", () => {
    const SK = "/Users/dev/src/sketches";
    const BOTH = skillSourcesKey([...SOURCES, { projectId: "repo-sk", path: SK }]);
    const DEPLOY: EditorTrigger = { char: "/", query: "deploy", from: 0, to: 7 };
    const sketches: SkillView = { name: "deploy", description: "Ship the current branch to staging.", scope: "project", projectId: "repo-sk", path: `${SK}/.claude/skills/deploy/SKILL.md` };
    const view = render(<Card commands={[]} trigger={DEPLOY} />);
    expect(labels()).toEqual(["/deploy"]);
    act(() => {
      useSkillsStore.setState((s) => ({ byKey: { ...s.byKey, [BOTH]: { status: "loading", skills: [] } } }));
    });
    view.rerender(<Card commands={[]} trigger={DEPLOY} sourcesKey={BOTH} members={["repo-cf", "repo-sk"]} />);
    expect(labels()).toEqual(["/deploy"]);
    // The new list may rank sketches' first, or a row the arrows moved to may be another.
    expect(press("down")).toBe(true);
    expect(press("enter")).toBe(true);
    expect(press("tab")).toBe(true);
    expect(insertTag).not.toHaveBeenCalled();
    expect(insertText).not.toHaveBeenCalled();
    act(() => {
      useSkillsStore.setState((s) => ({ byKey: { ...s.byKey, [BOTH]: { status: "ready", skills: [...SCANNED, sketches] } } }));
    });
    expect(headings()).toEqual(["repo-cf", "repo-sk"]); // no projects loaded here: the ids
    expect(labels()).toEqual(["/deploy", "/deploy"]);
    expect(press("down")).toBe(true);
    expect(press("enter")).toBe(true);
    expect(insertTag).toHaveBeenCalledWith({ from: 0, to: 7 }, { tagKind: "skill", projectId: "repo-sk", name: "deploy" });
  });

  it("a scan that failed: the card goes on with Claude Code's own commands", () => {
    useSkillsStore.setState({ byKey: { [KEY]: { status: "error", skills: [] } } });
    useBuiltinCommandsStore.setState({ commands: BUILTINS });
    render(<Card commands={[]} trigger={REVIEW} />);
    expect(labels()).toEqual(["/code-review"]);
  });

  it("a running thread's list waits for the scan too: it moves the project's skills into their group, as tags", () => {
    loading();
    render(<Card commands={running()} trigger={REVIEW} />);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(press("tab")).toBe(false);
    loaded();
    expect(labels()[0]).toBe("/review");
  });
});
