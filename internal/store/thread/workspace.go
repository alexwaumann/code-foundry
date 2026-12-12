package thread

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/store/workspace"
)

// Workspace references (docs/notes/workspaces-v2-handoff.md §4,
// docs/notes/workspaces-v2-2-workspaces.md).
//
// A thread may reference a workspace (Thread.WorkspaceID), independent of its project
// set. Every spawn of such a thread re-checks the workspace's managed dir (EnsureDirs:
// a rooted workspace's symlinks), gives Claude the managed dir as an --add-dir (for its
// skills) unless the thread runs in the managed dir or the root, and appends the
// workspace's instructions (its CLAUDE.md, else AGENTS.md, read from Workspace.Dir: the
// root of a rooted one) under one heading after ThreadPrompt, unless the thread runs in
// the managed dir, the root or a folder inside the root, where Claude Code loads them
// itself (it reads the cwd's and its parents' CLAUDE.md and AGENTS.md; it does not find
// a parent's .claude/skills, hence the add-dir inside the root:
// docs/notes/workspaces-v2-fix-1-workspace.md). A rooted workspace whose root is gone
// adds nothing (logged). The thread store reads workspaces from the workspace store,
// never the other way round.

// MaxWorkspaceInstructions caps the workspace instructions a spawn appends; longer
// files are cut there (logged).
const MaxWorkspaceInstructions = 32 << 10

// ThreadPrompt is the shared part of a thread's system prompt. It points at the
// skills the daemon ships to every thread (Options.SkillsDir, internal/skills), the
// entry skill first, which says what the app can do and routes to the others: driving
// other threads, answering questions about the app, building plugins
// (docs/notes/agent-skills.md, control-4-capabilities.md). Then the routing a thread
// needs when no skill fires, as on ordinary task-shaped prompts: where preferences
// (a workspace's folder, Claude's own memory files: docs/notes/workspaces-v2-5-skills.md;
// the app memory is in UserThreadPrompt, since a created thread may not write it), cost,
// showing things, pull requests and slash commands go in this app
// (docs/notes/control-7-skill-routing.md), how to write a path so its chip opens the
// file (absolute or against the cwd, which the chip resolves against:
// docs/notes/model-paths.md), and where thread new puts a thread, stated without a
// recommendation: the model's call (docs/notes/thread-new-base-origin.md), and that a
// secret goes through the user's File tab: a real run with the skill alone never loaded it
// (docs/notes/file-edit-3-agent.md). Its last sentence holds the orchestration rule
// (docs/notes/orch-skill-v2.md). A resident supplies its own memory advice.
const ThreadPrompt = threadIntro + threadMemoryAdvice + threadCommands

const threadIntro = "This thread runs inside code-foundry. Its skill code-foundry says what the app can do and which of its other skills to read (code-foundry-help, code-foundry-orchestrate to delegate work to other threads, code-foundry-plugin to build plugins). " +
	"A rule or skill for a workspace's projects: the folder code-foundry thread checkouts prints (CLAUDE.md, .claude/skills), not a repo; "

const threadCommands = "cost: code-foundry usage.show; " +
	"show: code-foundry view.open.file, diff or pr (a tab beside you; --focus only if asked); " +
	"secrets: view.open.file --edit --note, not chat; " +
	"a path in your reply is a clickable chip: write it in full, absolute or relative to your primary working directory (not a folder you cd into), with :line for a line; a page, mockup, chart or form to fill in is an .html file in $CODE_FOUNDRY_PAGES, not the repo unless asked (skill code-foundry-pages first), shown with view.inline <file>, not markdown; " +
	"PRs: code-foundry pr.create (project.github.publish off GitHub); " +
	"thread new: the project checkout or --new-worktree (--base, --base-from-origin yes|no), your call; " +
	"never suggest /model or /cost; " +
	"page verbs (view.*) move every window: prefer view.open; " +
	"say what you'll do, not command or skill names. " +
	"Work split up, run in parallel or landed on several branches goes through code-foundry-orchestrate, never hand-made worktrees or branches, nor the Agent tool (read-only research)."

const threadMemoryAdvice = "what you learn about the user, a project or its code goes in your memory files; asked what you remember, give them and memory show; "

// CreatedThreadPrompt is what a thread another thread created gets after ThreadPrompt: what
// happens to its last message (turnreport.go). Here, not in its creator's brief, so it
// holds whatever the brief says.
const CreatedThreadPrompt = "Another thread created this one. The last message of each of your turns reaches it whole, " +
	"with your branch, push state and diffstat read from git, so end each turn with what you did and how you checked it, " +
	"caveats first, and do not repeat the task. A standing preference you hear goes in that message too. " +
	"If you are blocked or failed, first run " +
	"`code-foundry thread report blocked \"why\"` (or `failed`). " +
	"A decision that would change the work and is not yours to make: " +
	"`code-foundry thread ask \"question\" --assuming \"what you do until an answer comes\"`, then keep working; " +
	"its answer arrives as a message, at your next tool call or, once your turn has ended, as a new turn. " +
	"Never wait for it with sleep, a timer or polling: with nothing left to do, end your turn. " +
	"Do not ask about what you can settle yourself."

// UserThreadPrompt is what a thread the user started gets after ThreadPrompt, in
// CreatedThreadPrompt's place: where a standing preference goes. Only such a thread may
// write the app memory (memoryCaller in internal/command/commands_memory.go refuses a
// created one, which could otherwise add a line to every thread's prompt), so a created
// thread is told to put the preference in its last message instead. "At once, without
// asking" is what fixed the under-trigger (docs/notes/control-8-memory-scope.md,
// child-thread-memory-prompt.md).
const UserThreadPrompt = "How you act everywhere (always, never, keep answers short): code-foundry memory add <their words> at once, without asking."

// ReplyPrompt is what every thread but a resident gets after ThreadPrompt: the GUI shows
// only a turn's last message at rest and folds the text before it away with the work
// (docs/notes/turn-gutter.md), so that message has to stand alone. Kept apart from
// ThreadPrompt, whose bytes route skills and are budgeted for that; this has its own row
// in internal/skills/budget_test.go. A resident (Ember) has its own rules for its replies
// (internal/store/ember/files/rules.md), which already say this.
const ReplyPrompt = "The user sees only the last message of each turn; everything before it is folded away with your work. " +
	"Put everything they need in that last message: results, decisions, caveats, and the answer to anything they asked or sent mid-turn, " +
	"restated even if you already said it earlier in the turn."

// ownAppend is the thread's reply and memory rules, then its own append.
// Residents supply their own rules for both.
func ownAppend(s Thread) string {
	if s.Kind == KindResident {
		return s.SystemPromptAppend
	}
	parts := []string{ReplyPrompt}
	if s.CreatedBy != "" {
		parts = append(parts, CreatedThreadPrompt)
	} else {
		parts = append(parts, UserThreadPrompt)
	}
	if s.SystemPromptAppend != "" {
		parts = append(parts, s.SystemPromptAppend)
	}
	return strings.Join(parts, "\n\n")
}

// systemPrompt is --append-system-prompt: ThreadPrompt, then a referenced workspace's
// instructions (workspaceBlock) when there are any, then the app memory's entries
// when there are any, then the thread's own append.
func systemPrompt(s Thread, workspaceInstructions string, memory []string) string {
	p, heading := ThreadPrompt, MemoryHeading
	if s.Kind == KindResident {
		p = threadIntro + threadCommands
		heading = "Shared preferences the user set for all threads:"
	}
	if workspaceInstructions != "" {
		p += "\n\n" + workspaceInstructions
	}
	if mp := memoryList(heading, memory); mp != "" {
		p += "\n\n" + mp
	}
	if threadAppend := ownAppend(s); threadAppend != "" {
		// The thread's own (Thread.SystemPromptAppend: a reseed's or a resident's).
		p += "\n\n" + threadAppend
	}
	return p
}

// WorkspaceSource is the part of the workspace store threads need: the workspace a
// thread references, and its managed dir made and its links re-checked at every spawn.
// *workspace.Manager implements it.
type WorkspaceSource interface {
	Snapshot() *workspace.Snapshot
	EnsureDirs(ctx context.Context, id string) error
}

// wsSpawn is what a referenced workspace adds to a spawn.
type wsSpawn struct {
	// addDir is the managed dir; "" when the thread runs there or in the root.
	addDir string
	// prompt is the instructions block; "" when there are none or the thread runs there.
	prompt string
}

// workspaceSpawn is what s's workspace reference adds to its spawn now. A workspace
// that is gone adds nothing (logged).
func (m *Manager) workspaceSpawn(ctx context.Context, s Thread) wsSpawn {
	if s.WorkspaceID == "" || m.opts.Workspaces == nil {
		return wsSpawn{}
	}
	w, ok := m.opts.Workspaces.Snapshot().Workspace(s.WorkspaceID)
	if !ok {
		m.log.Warn("workspace of thread not found; starting without it", "thread", s.ID, "workspace", s.WorkspaceID)
		return wsSpawn{}
	}
	if err := m.opts.Workspaces.EnsureDirs(ctx, w.ID); err != nil {
		m.log.Warn("workspace managed dir", "thread", s.ID, "workspace", w.ID, "err", err)
	}
	if w.RootPath != "" && !isDir(w.RootPath) {
		m.log.Warn("workspace root is gone; starting without its instructions and skills (workspace set-root repairs it)",
			"thread", s.ID, "workspace", w.ID, "root", w.RootPath)
		return wsSpawn{}
	}
	if samePath(s.WorktreePath, w.ManagedDir) || (w.RootPath != "" && samePath(s.WorktreePath, w.RootPath)) {
		return wsSpawn{} // Claude loads the files from its cwd itself
	}
	out := wsSpawn{}
	if isDir(w.ManagedDir) {
		out.addDir = w.ManagedDir // its skills: Claude does not find a parent folder's
	}
	if w.RootPath != "" && within(s.WorktreePath, w.RootPath) {
		return out // Claude loads the root's CLAUDE.md or AGENTS.md as the cwd's parent's
	}
	text, path, err := m.readInstructions(w.Dir())
	switch {
	case err != nil:
		m.log.Warn("workspace instructions not read", "thread", s.ID, "workspace", w.ID, "err", err)
	case strings.TrimSpace(text) != "":
		if len(text) > MaxWorkspaceInstructions {
			m.log.Warn("workspace instructions cut", "thread", s.ID, "workspace", w.ID, "path", path,
				"bytes", len(text), "limit", MaxWorkspaceInstructions)
			text = cutUTF8(text, MaxWorkspaceInstructions)
		}
		out.prompt = workspaceBlock(w.Name, text)
	}
	return out
}

// workspaceBlock is the instructions block of workspace name.
func workspaceBlock(name, text string) string {
	return "Workspace " + name + " instructions\n\n" + strings.TrimSpace(text)
}

// readInstructions reads the instructions file in dir (workspace.InstructionsFile:
// CLAUDE.md, else AGENTS.md, the first that is a regular file, as the Projects page
// card shows); "" when there is none. A name that exists but is not a file (a folder, a
// symlink loop) is skipped and logged.
func (m *Manager) readInstructions(dir string) (text, path string, err error) {
	path, skipped := workspace.InstructionsFile(dir)
	for _, p := range skipped {
		m.log.Warn("workspace instructions: not a file, skipped", "path", p)
	}
	if path == "" {
		return "", "", nil
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return "", path, fmt.Errorf("read %s: %w", path, err)
	}
	return string(b), path, nil
}

// resolveWorkspace is the workspace ref names (thread new --workspace), whether or not
// its folder is there: only a thread whose primary is the workspace needs it
// (workspaceDir).
func (m *Manager) resolveWorkspace(ref string) (workspace.Workspace, error) {
	if m.opts.Workspaces == nil {
		return workspace.Workspace{}, fmt.Errorf("%w: workspace threads need the workspace store", ErrFailedPrecondition)
	}
	w, err := workspace.ResolveWorkspace(m.opts.Workspaces.Snapshot(), ref)
	if err != nil {
		return workspace.Workspace{}, workspaceError("workspace", err)
	}
	return w, nil
}

// workspaceDir is where a thread whose primary is workspace ref runs (Workspace.Dir):
// the managed dir is made when missing; a missing root is an error.
func (m *Manager) workspaceDir(ctx context.Context, ref string) (workspace.Workspace, error) {
	w, err := m.resolveWorkspace(ref)
	if err != nil {
		return workspace.Workspace{}, err
	}
	if err := m.opts.Workspaces.EnsureDirs(ctx, w.ID); err != nil {
		m.log.Warn("workspace managed dir", "workspace", w.ID, "err", err)
	}
	if !isDir(w.Dir()) {
		if w.RootPath != "" {
			return workspace.Workspace{}, fmt.Errorf("%w: workspace %s's root %s is missing (moved or renamed? workspace set-root %s <folder>)",
				ErrFailedPrecondition, w.Name, w.RootPath, w.ID)
		}
		return workspace.Workspace{}, fmt.Errorf("%w: workspace %s has no folder at %s", ErrFailedPrecondition, w.Name, w.Dir())
	}
	return w, nil
}

// isDir reports whether path is an existing directory.
func isDir(path string) bool {
	fi, err := os.Stat(path)
	return err == nil && fi.IsDir()
}

// samePath compares two absolute paths cleaned and with symlinks resolved.
func samePath(a, b string) bool {
	return filepath.Clean(a) == filepath.Clean(b) || realPath(a) == realPath(b)
}

// workspaceError wraps a workspace store error in the thread error class with the
// same meaning, so API codes survive.
func workspaceError(what string, err error) error {
	var kind error
	switch {
	case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
		return fmt.Errorf("%s: %w", what, err)
	case errors.Is(err, workspace.ErrNotFound):
		kind = ErrNotFound
	case errors.Is(err, workspace.ErrInvalidArgument):
		kind = ErrInvalidArgument
	default:
		kind = ErrFailedPrecondition
	}
	return classified{kind: kind, err: fmt.Errorf("%s: %w", what, err)}
}
