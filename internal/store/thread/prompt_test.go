package thread

import (
	"strings"
	"testing"
)

// Every thread's system prompt points at the skills the daemon ships and routes
// parallel work to the orchestrate skill even when it does not fire; a workspace
// thread's adds its line. Static: claude caches the system prompt, so nothing per spawn
// may be in it.
func TestSystemPrompt(t *testing.T) {
	if got := systemPrompt("", nil, ""); got != ThreadPrompt {
		t.Errorf("project thread: %q", got)
	}
	// The entry skill comes first (control-4-capabilities).
	if !strings.HasPrefix(ThreadPrompt, "This thread runs inside code-foundry. Its skill code-foundry says what the app can do and which of its other skills to read (") {
		t.Errorf("ThreadPrompt does not name the entry skill first: %q", ThreadPrompt)
	}
	for _, want := range []string{"code-foundry-orchestrate", "code-foundry-help", "code-foundry-plugin", "delegate work to other threads", "build plugins",
		"split up, run in parallel or landed on several branches", "nor the Agent tool (read-only research)", "never hand-made worktrees"} {
		if !strings.Contains(ThreadPrompt, want) {
			t.Errorf("ThreadPrompt does not name %q: %q", want, ThreadPrompt)
		}
	}
	// The routing that holds when no skill fires (control-7-skill-routing): preferences,
	// cost, showing things in the thread's own panel, path chips (how to write a path:
	// model-paths) and HTML, pull requests, where thread new puts a thread (the model's
	// call, no recommendation: thread-new-base-origin), replaced slash commands, page
	// verbs, no command names to the user.
	//
	// The scope rule (control-8-memory-scope), with the workspace's folder beside Claude's
	// own memory: without it a "remember for this workspace" went to memory add, then to the
	// primary repo's CLAUDE.md (workspaces-v2-5-skills). The app memory's clause is
	// UserThreadPrompt's (TestUserThreadPrompt).
	for _, want := range []string{"A rule or skill for a workspace's projects: the folder code-foundry thread checkouts prints (CLAUDE.md, .claude/skills), not a repo; " +
		"what you learn about the user, a project or its code goes in your memory files; asked what you remember, give them and memory show; ",
		"code-foundry usage.show", "view.open.file, diff or pr (a tab beside you; --focus only if asked)", "secrets: view.open.file --edit --note, not chat",
		"a path in your reply is a clickable chip: write it in full, absolute or relative to your primary working directory (not a folder you cd into), with :line for a line", "a page, mockup, chart or form to fill in is an .html file in $CODE_FOUNDRY_PAGES, not the repo unless asked (skill code-foundry-pages first), shown with view.inline <file>, not markdown", "code-foundry pr.create (project.github.publish",
		"thread new: the project checkout or --new-worktree (--base, --base-from-origin yes|no), your call",
		"/model or /cost", "page verbs (view.*) move every window: prefer view.open", "not command or skill names"} {
		if !strings.Contains(ThreadPrompt, want) {
			t.Errorf("ThreadPrompt does not route %q: %q", want, ThreadPrompt)
		}
	}
	// Its size budget, 1,514 bytes, is in the skills' table (internal/skills/budget_test.go).
	for _, sway := range []string{"In place", "Fresh copy", "prefer", "unless the user"} {
		if strings.Contains(placementClause(t), sway) {
			t.Errorf("the thread new clause recommends a placement (%q): %q", sway, placementClause(t))
		}
	}
	ws := workspaceBlock("login", "Use tabs.")
	if got := systemPrompt(ws, nil, ""); got != ThreadPrompt+"\n\n"+ws {
		t.Errorf("workspace thread: %q", got)
	}
	// A reseed's (or a resident's) append comes last, after a blank line.
	if got := systemPrompt(ws, nil, "You are Ember."); got != ThreadPrompt+"\n\n"+ws+"\n\nYou are Ember." {
		t.Errorf("seeded thread: %q", got)
	}
	// The one $ is the pages folder's variable, which the model expands in its shell.
	if strings.ContainsAny(strings.ReplaceAll(ThreadPrompt, "$CODE_FOUNDRY_PAGES", ""), "\n$`") {
		t.Errorf("ThreadPrompt is one static line: %q", ThreadPrompt)
	}
}

// placementClause is ThreadPrompt's clause on where thread new puts a thread.
func placementClause(t *testing.T) string {
	t.Helper()
	for _, c := range strings.Split(ThreadPrompt, "; ") {
		if strings.HasPrefix(c, "thread new:") {
			return c
		}
	}
	t.Fatalf("ThreadPrompt has no thread new clause: %q", ThreadPrompt)
	return ""
}

// The GUI folds a turn down to its last message (docs/notes/turn-gutter.md), so every
// thread but a resident is told to put everything in it; one static line like the rest.
func TestReplyPrompt(t *testing.T) {
	for _, want := range []string{"The user sees only the last message of each turn; everything before it is folded away with your work.",
		"Put everything they need in that last message: results, decisions, caveats, and the answer to anything they asked or sent mid-turn",
		"restated even if you already said it earlier in the turn."} {
		if !strings.Contains(ReplyPrompt, want) {
			t.Errorf("ReplyPrompt does not say %q: %q", want, ReplyPrompt)
		}
	}
	if strings.ContainsAny(ReplyPrompt, "\n$`") {
		t.Errorf("ReplyPrompt is one static line: %q", ReplyPrompt)
	}
	// After ThreadPrompt (and the workspace's and memory's blocks), as the thread's own part.
	if got, want := systemPrompt("", nil, ownAppend(Thread{})), ThreadPrompt+"\n\n"+ReplyPrompt+"\n\n"+UserThreadPrompt; got != want {
		t.Errorf("a user's thread: %q", got)
	}
}

// Only a thread the user started may write the app memory (memory.add refuses a created
// one), so only its prompt sends a standing preference there; a created thread's puts
// it in the last message its creator gets (child-thread-memory-prompt.md).
func TestUserThreadPrompt(t *testing.T) {
	const add = "code-foundry memory add"
	for _, p := range []string{ThreadPrompt, ReplyPrompt, CreatedThreadPrompt} {
		if strings.Contains(p, add) {
			t.Errorf("a prompt a created thread gets names %q: %q", add, p)
		}
	}
	if want := "How you act everywhere (always, never, keep answers short): code-foundry memory add <their words> at once, without asking."; UserThreadPrompt != want {
		t.Errorf("UserThreadPrompt = %q", UserThreadPrompt)
	}
	if !strings.Contains(CreatedThreadPrompt, "A standing preference you hear goes in that message too.") {
		t.Errorf("CreatedThreadPrompt does not say where a preference goes: %q", CreatedThreadPrompt)
	}
	if strings.ContainsAny(UserThreadPrompt, "\n$`") {
		t.Errorf("UserThreadPrompt is one static line: %q", UserThreadPrompt)
	}
	mem := []string{"Always open PRs as drafts"}
	for _, tt := range []struct {
		name    string
		s       Thread
		wantAdd bool
	}{
		{"a user's thread", Thread{}, true},
		{"a resident", Thread{Kind: KindResident, SystemPromptAppend: "You are Ember."}, true},
		{"a created thread", Thread{CreatedBy: "s-1"}, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			got := systemPrompt("", mem, ownAppend(tt.s))
			if strings.Contains(got, add) != tt.wantAdd {
				t.Errorf("names %q: %v, want %v: %q", add, !tt.wantAdd, tt.wantAdd, got)
			}
			if strings.Contains(got, UserThreadPrompt) != tt.wantAdd || strings.Contains(got, CreatedThreadPrompt) == tt.wantAdd {
				t.Errorf("prompt = %q", got)
			}
			// The shared part is the same bytes for both: only the thread's own part varies.
			if !strings.HasPrefix(got, ThreadPrompt+"\n\n"+MemoryHeading) {
				t.Errorf("prompt does not start with ThreadPrompt and the memory: %q", got)
			}
		})
	}
	// The memory's heading names the commands, but sends no new entry there itself: a
	// created thread reads it too.
	if strings.Contains(MemoryHeading, "goes here") {
		t.Errorf("MemoryHeading sends a new preference to the memory: %q", MemoryHeading)
	}
}
