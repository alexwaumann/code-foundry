package command

import (
	"context"
	"fmt"
	"os"
	"reflect"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/model"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Models and effort (reasoning) levels offered for new threads, both from internal/model.
// Models are pinned ids with the 1M suffix ("claude-opus-5-5[1m]"). A retired model or
// level (a saved one reads as its replacement) is refused here like any unknown value.
// The ThreadService API also accepts full model names outside the registry.
var (
	ThreadModels  = model.Values()
	ThreadEfforts = model.EffortValues()
)

// threadModelHelp describes the model arg; the enum values list the registry.
const threadModelHelp = "Model: a claude-* id with the 1M context suffix; quote it in the shell ('claude-opus-5-5[1m]')"

// ThreadPermissions are thread.new's permission values, mapped to the claude
// --permission-mode they select by threadPermissionModes. Full access
// (bypassPermissions) is deliberately not offered.
var ThreadPermissions = []string{"supervised", "accept-edits", "auto"}

// supervisedHelp says what supervised does: Claude's manual mode, which asks before
// edits and commands but runs reads, searches and read-only commands unasked, and the
// protocol verbs every thread has pre-allowed (thread.ProtocolAllowedTools).
const supervisedHelp = "supervised (asks before edits and commands, not read-only ones or thread report/ask/list/read, project list)"

var threadPermissionModes = map[string]v1.PermissionMode{
	"supervised":   v1.PermissionMode_PERMISSION_MODE_SUPERVISED,
	"accept-edits": v1.PermissionMode_PERMISSION_MODE_ACCEPT_EDITS,
	"auto":         v1.PermissionMode_PERMISSION_MODE_AUTO,
}

// splitList splits a list arg, dropping blanks: its items have commas between them, or a line
// each when the flag was given more than once (ArgSpec.Repeatable).
func splitList(v string) []string {
	var out []string
	for p := range strings.FieldsFuncSeq(v, func(r rune) bool { return r == ',' || r == '\n' }) {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}

// projectRefs is splitList for a list of project refs: a path ref's leading ~/ is
// expanded, which a shell does not do after a comma (--projects web,~/src/api). The
// daemon runs as the user, so its home is the CLI's.
func projectRefs(v string) []string {
	refs := splitList(v)
	for i, r := range refs {
		if r == "~" || strings.HasPrefix(r, "~/") {
			if home, err := os.UserHomeDir(); err == nil {
				refs[i] = home + r[1:]
			}
		}
	}
	return refs
}

func hasThread(c Context) bool { return c.ActiveThreadID != "" }

func hasProjectOrWorktree(c Context) bool {
	return c.ActiveProjectID != "" || c.ActiveWorktreePath != ""
}

// canStartThread is thread.new's availability: a GUI caller needs an active
// repository or worktree, or the composer (whose target may be no project at all). A
// CLI caller (no active view) names everything with flags, and --workspace, --projects or
// --no-project alone are enough, which When cannot see, so Run validates instead.
func canStartThread(c Context) bool {
	return hasProjectOrWorktree(c) || c.ActiveView == "" || c.ActiveView == "compose"
}

// noProjectAlone refuses thread.new's no-project with any arg that places the thread
// in a project or workspace.
func noProjectAlone(a Args) error {
	for _, name := range []string{"project", "worktree", "workspace", "projects", "like", "new-branch", "new-worktree", "base", "base-from-origin", "branch"} {
		if a.String(name) != "" || a.Bool(name) {
			return InvalidArg(name, "no-project starts a thread without a project; it does not take %s", name)
		}
	}
	return nil
}

// createdMessage is the first part of what thread.new says, also with like, about the
// thread req made (res): where it runs, its projects, workspace and mode, and what the
// placement did with the primary. Project ids are named through name.
func createdMessage(req CreateThreadParams, res *CreateThreadResult, name func(string) string) string {
	s := res.Thread
	if req.BackgroundSetup {
		return "created thread " + threadLabel(s) + "; it is being set up" // nothing is placed yet
	}
	msg := "created thread " + threadLabel(s) + " in " + s.GetWorktreePath()
	if n := len(s.GetProjectIds()); n > 1 {
		msg += fmt.Sprintf(" (%d projects: %s; worktree list lists them)", n, strings.Join(mapNames(s.GetProjectIds(), name), ", "))
	}
	if s.GetWorkspaceId() != "" {
		msg += " (workspace " + s.GetWorkspaceId() + ")"
	}
	if req.NoProject || (req.LikeThreadID != "" && len(s.GetProjectIds()) == 0 && s.GetProjectId() == "" && s.GetWorkspaceId() == "") {
		msg += " (no project)" // also a like of a thread without one
	}
	switch {
	case res.MadeWorktree && res.MadeBranch && s.GetBaseRef() != "":
		msg += " (new worktree from " + s.GetBaseRef() + ")"
	case res.MadeWorktree:
		msg += " (new worktree on existing branch " + s.GetBranch() + ")"
	case res.ExistingWorktree && res.SharedWith != "":
		msg += " (worktree " + s.GetWorktreePath() + ", shared with " + res.SharedWith + ")"
	case res.ExistingWorktree:
		msg += " (existing worktree)"
	case s.GetCreatedWorktree():
		msg += " (worktrees on " + s.GetBranch() + ")" // the primary is a folder
	}
	if res.WorktreeModeDropped {
		msg += " (no worktrees: none of its projects has git, so it runs in their folders)"
	}
	return msg
}

// threadLabel is "name (id)" or just the id.
func threadLabel(s *v1.Thread) string {
	if s.GetName() != "" {
		return s.GetName() + " (" + s.GetId() + ")"
	}
	return s.GetId()
}

// RegisterThreadLifecycle registers thread.new, thread.rename, thread.fork, thread.remove,
// thread.move, thread.pin, thread.archive, thread.snooze, and the metadata, flags and restart
// commands. There is no close or reconnect: a message starts a stopped thread and
// the daemon stops idle ones.
func RegisterThreadLifecycle(r *Registry, b ThreadBackend, e Emitter, opts ...ThreadLifecycleOption) error {
	var o threadLifecycleOptions
	for _, opt := range opts {
		opt(&o)
	}
	return r.RegisterAll(needs(b,
		Command{
			Name: "thread.new",
			// worktree.list: a thread on a checkout holds it from cleanup (cleanup.heldBy).
			Page:  &PageAction{Changes: []string{"thread.list", "worktree.list"}, NewTab: true},
			JSON:  reflect.TypeFor[pageapi.ThreadCreated](),
			Title: "New Thread",
			Description: "Start Claude Code in a worktree (default: the active worktree, else the active project's main worktree, else where the thread this runs in runs), or in a new worktree. " +
				"Inside a thread it copies that thread's projects, branch and mode. " +
				"With no-project it belongs to no project and runs in your home directory.",
			Category:    "Thread",
			Keybindings: []string{"cmd+n"},
			// The thread menu's New thread on this branch: the window
			// shows the composer filled in from the thread.
			Rows: []Row{{Args: map[string]string{"like": activeWord}, Title: "New thread on this branch", NoKeybinding: true, When: canNewLike}},
			Args: []ArgSpec{
				{Name: "project", Type: String, Context: ContextProject, Description: "Project id or name it runs in (with projects or like: one of them)"},
				{Name: "worktree", Type: Path, Context: ContextWorktree, Description: "Worktree path (with workspace: a member worktree)"},
				{Name: "workspace", Type: String, Description: "Workspace id or name: its projects (unless projects) and instructions; project workspace runs it in its folder (a project named workspace wins)"},
				{Name: "projects", Type: String, Repeatable: true, Description: "Projects it works in (project:base with new-worktree); it runs in the first unless project"},
				{Name: "like", Type: String, ID: ThreadID, Description: "Thread to copy projects, branch, mode and checkouts from"},
				{Name: "new-branch", Type: Bool, Description: "With like, or in a thread: a new branch, new worktrees"},
				{Name: "model", Type: Enum, Enum: ThreadModels, Description: threadModelHelp + " (default: settings threads.default_model)"},
				{Name: "effort", Type: Enum, Enum: ThreadEfforts, Description: "Reasoning level (default: settings threads.default_effort)"},
				{Name: "permission", Type: Enum, Enum: ThreadPermissions, Default: "auto",
					Description: supervisedHelp + ", accept-edits (edits allowed) or auto"},
				{Name: "new-worktree", Type: Bool, Description: "New worktrees on a new branch (named from the prompt by projects.branch_naming, e.g. feat/add-filter, else cf/<thread id>); =false: each project's own checkout"},
				{Name: "base", Type: String, Description: "Ref the new worktree branches from (default: the default branch; a branch name means origin's copy, fetched, unless the local one is ahead or base-from-origin is no); needs new-worktree; ignored when branch exists"},
				baseFromOriginArg,
				{Name: "branch", Type: String, Description: "The new worktree's branch: an existing one is checked out; a new one with a / is used as given, else it is the slug the naming mode wraps (feat/<slug>, <prefix>/<slug>); needs new-worktree"},
				{Name: "name", Type: String, Description: "Thread name (default: generated from the first message)"},
				{Name: "prompt", Type: String, FileOrStdin: true, Description: "The first message" + FileInput},
				attachmentsArg,
				{Name: "composer-prompt", Type: String, Internal: ForWindow, Description: "The GUI's text of prompt with its tag tokens, for display"},
				backgroundSetupArg, draftJSONArg,
				{Name: "no-project", Type: Bool, Description: "Start the thread without a project, in your home directory (no placement or worktree flags with it)"},
				{Name: "created-by", Type: String, DefaultToThreadEnv: true, ID: ThreadID,
					Description: "Id of the thread whose agent creates this one, noted at the top of the new thread (default: the thread this command runs in, $CODE_FOUNDRY_THREAD; pass an empty value to opt out)"},
				{Name: "brief", Type: String, Description: "What the thread is for, in at most 500 characters (shown with the creator's note)"},
				{Name: "labels", Type: String, Repeatable: true, Description: "Comma-separated labels (lowercase letters, digits, -, _, . and /)"},
				{Name: "budget", Type: String, Description: "Spending limit in USD at Claude API rates, e.g. 5.00: Claude is interrupted when the thread's cost reaches it"},
				{Name: "notify", Type: Bool, Description: "With created-by: wake the creator with a message when the new thread settles, until a wake says it finished " +
					"(a prompt, a question or an error does not end it); the creator's next thread.send to it subscribes again"},
				{Name: "notify-repeat", Type: Bool, Description: "With notify: keep waking the creator each time the thread settles, until it is archived"},
				{Name: "notify-group", Type: String, Description: "Like notify, but one wake for the group: its threads' wakes wait until all of them settled, and come at once for a failure, a prompt or a question"},
				createdFocusArg,
				{Name: "key", Type: String, Description: "An idempotency key (at most 128 characters): repeating thread.new with a key its creator used " +
					"in the last 24 hours prints the thread made then and starts nothing (--json: reused is true)"},
				composeArg,
			},
			// Also where New thread on this branch is offered: a thread in its workspace's folder.
			When: func(c Context) bool { return canStartThread(c) || canNewLike(c) },
			Asks: newThreadAsk(b, r.projectNamer),
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				ws, projects := a.String("workspace"), projectRefs(a.String("projects"))
				project, worktree := a.String("project"), a.Path("worktree")
				if a.String("like") != "" {
					// like copies the thread's placement: the window's project or worktree, which
					// the context gives, is not a choice of another primary.
					if !a.Given("project") {
						project = ""
					}
					if !a.Given("worktree") {
						worktree = ""
					}
				}
				unplaced := false
				if a.Bool("no-project") {
					if err := noProjectAlone(a); err != nil {
						return Result{}, err
					}
				} else if project == "" && worktree == "" && ws == "" && len(projects) == 0 && a.String("like") == "" {
					unplaced = true
				}
				req := CreateThreadParams{
					ProjectID: project, WorktreePath: worktree, Model: a.String("model"),
					Effort: a.String("effort"), Name: a.String("name"), InitialPrompt: a.String("prompt"),
					ComposerPrompt: a.String("composer-prompt"), PermissionMode: threadPermissionModes[a.String("permission")],
					WorkspaceID: ws, NoProject: a.Bool("no-project"),
					ProjectIDs: projects, LikeThreadID: a.String("like"), NewBranch: a.Bool("new-branch"),
					CreatedBy: a.String("created-by"), StartedBy: callersThread(c), Brief: a.String("brief"), Labels: splitList(a.String("labels")),
					Notify: a.Bool("notify") || a.String("notify-group") != "", NotifyGroup: a.String("notify-group"), RequestID: a.String("key"),
					NotifyRepeat:    a.Bool("notify-repeat"),
					BackgroundSetup: a.Bool("background-setup"), DraftJSON: a.String("draft-json"),
					// A model or effort from the settings' default, not chosen: a resident's
					// worker defaults may replace it.
					ModelDefaulted:  a.String("model") != "" && !a.Given("model"),
					EffortDefaulted: a.String("effort") != "" && !a.Given("effort"),
				}
				if unplaced {
					// From a thread (its CLI or a page it shows): where that thread runs,
					// unless --created-by= opted out of that thread altogether.
					placed := false
					if !a.Blank("created-by") {
						var err error
						if placed, err = callerPlacement(ctx, b, c, &req); err != nil {
							return Result{}, err
						}
					}
					if !placed && a.Blank("created-by") && c.ActiveThreadID != "" {
						return Result{}, InvalidArg("created-by", "an empty created-by opts out of the thread this runs in, its placement too; name a project, worktree, workspace or like (or no-project)")
					}
					if !placed {
						return Result{}, InvalidArg("worktree", "a worktree, project, or workspace is required (or no-project)")
					}
					if req.NoProject {
						if err := noProjectAlone(a); err != nil {
							return Result{}, InvalidArg("project", "the thread this runs in has no project, so the new thread has none either; name a project for a worktree or branch")
						}
					}
				}
				if req.Notify && strings.TrimSpace(req.CreatedBy) == "" {
					return Result{}, InvalidArg("notify", "needs created-by (the thread to wake; the CLI defaults it to $CODE_FOUNDRY_THREAD inside a thread)")
				}
				if req.NotifyRepeat && !req.Notify {
					return Result{}, InvalidArg("notify-repeat", "--notify-repeat only applies with --notify or --notify-group")
				}
				if a.Has("budget") {
					usd, err := parseUSD("budget", a.String("budget"))
					if err != nil {
						return Result{}, err
					}
					req.BudgetUSD = usd
				}
				fromOrigin, err := baseFromOrigin(a)
				if err != nil {
					return Result{}, err
				}
				newBranch := a.Bool("new-worktree") || req.NewBranch
				switch {
				case req.NewBranch && a.Given("new-worktree") && !a.Bool("new-worktree"):
					return Result{}, InvalidArg("new-branch", "a new branch is made in new worktrees; it does not go with new-worktree=false")
				case newBranch:
					req.NewWorktree = &v1.NewWorktree{BaseRef: a.String("base"), Branch: a.String("branch"), BaseFromOrigin: fromOrigin}
				case a.String("base") != "":
					return Result{}, InvalidArg("base", "--base only applies with --new-worktree or --new-branch")
				case fromOrigin != nil:
					return Result{}, InvalidArg("base-from-origin", "--base-from-origin only applies with --new-worktree or --new-branch")
				case a.String("branch") != "":
					return Result{}, InvalidArg("branch", "--branch only applies with --new-worktree or --new-branch")
				case a.Given("new-worktree"):
					// --new-worktree=false: each project's own checkout, also when the copied
					// thread (like, or the creating one) works in worktrees.
					req.CheckoutMode = true
				}
				if err := o.checkComposer(a.String("compose")); err != nil {
					return Result{}, err
				}
				if req.Attachments, err = stageAttachments(ctx, b, a); err != nil {
					return Result{}, err
				}
				res, err := b.Create(ctx, req)
				if err != nil {
					return Result{}, err
				}
				s := res.Thread
				if res.Reused {
					return Result{Message: "thread " + threadLabel(s) + " in " + s.GetWorktreePath() +
						" was created earlier for request id " + req.RequestID + "; nothing new started", JSON: pageapi.ThreadCreated{Thread: publicrecord.Thread(s), Reused: true}}, nil
				}
				focusCreated(e, a, s)
				msg := createdMessage(req, res, r.projectNamer(ctx))
				// Collision hints, never a refusal: printed on stderr.
				warnings := res.Hints
				if w := o.sentFrom(ctx, c, a.String("compose"), s.GetId()); w != "" {
					warnings = append(warnings, "thread "+s.GetId()+" was made, but "+w)
				}
				if req.Notify {
					msg += "; " + notifyLine(req)
				}
				return Result{Message: msg, JSON: pageapi.ThreadCreated{Thread: publicrecord.Thread(s)}, Warnings: warnings}, nil
			},
		},
		Command{
			Name:        "thread.rename",
			JSON:        threadRecord,
			Title:       "Rename Thread",
			Description: "Set the thread's name, which turns off automatic naming; or with auto name it again by its overall task, from its first message and latest turns.",
			Category:    "Thread",
			// cmd+r is tab.rename since the shell: on a thread's tab it renames the thread here.
			// Regenerate Thread Name.
			Rows: []Row{{Args: map[string]string{"auto": "true"}, Title: "Regenerate Thread Name"}},
			Ask:  []string{"name"},
			Args: []ArgSpec{
				{Name: "name", Type: String, Positional: true, Description: "New name"},
				threadArg(),
				{Name: "auto", Type: Bool, Description: "Name it again by its overall task instead"},
			},
			When: hasThread,
			Undo: threadUndo(b, renameUndoLabel(b)),
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				var res *v1.Thread
				ctx, err := undoingThread(ctx)
				if err != nil {
					return Result{}, err
				}
				switch name := a.String("name"); {
				case a.Bool("auto") && name != "":
					return Result{}, InvalidArg("auto", "give a name or auto, not both")
				case a.Bool("auto"):
					res, err = b.RegenerateName(ctx, a.String("thread"))
				case name == "":
					return Result{}, InvalidArg("name", "give the thread's new name, or auto to name it again by its task")
				default:
					res, err = b.Rename(ctx, a.String("thread"), name)
				}
				if err != nil {
					return Result{}, err
				}
				return Result{Message: "renamed thread " + threadLabel(res), JSON: publicrecord.Thread(res)}, nil
			},
		},
		Command{
			Name:        "thread.fork",
			Page:        &PageAction{Changes: []string{"thread.list"}, NewTab: true},
			JSON:        threadRecord,
			Title:       "Fork Thread",
			Description: "Start a new thread that continues this thread's conversation, all of it or, with at, up to and including one finished turn. The fork works in this thread's checkouts as they are now: files are never rewound to that turn.",
			Category:    "Thread",
			Args: []ArgSpec{threadArg(), {Name: "name", Type: String, Description: "Name for the fork"}, {
				Name: "at", Type: String,
				Description: "A finished turn to fork from: its turn end's item id, or its #ordinal (a \"turn end\" line of thread read). " +
					"The fork's conversation and timeline end with that turn; later turns, and items placed after it, are left out (default: the whole conversation)",
			}, createdFocusArg},
			When: hasThread,
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				s, err := b.Fork(ctx, a.String("thread"), a.String("name"), a.String("at"), callersThread(c))
				if err != nil {
					return Result{}, err
				}
				focusCreated(e, a, s)
				return Result{Message: "forked " + a.String("thread") + " into " + threadLabel(s), JSON: publicrecord.Thread(s)}, nil
			},
		},
		Command{
			Name:          "thread.remove",
			Page:          &PageAction{Changes: []string{"command.list", "mcp.list", "thread.agents", "thread.list", "thread.read", "thread.subscriptions", "usage.get", "worktree.list"}},
			JSON:          reflect.TypeFor[pageapi.ThreadBatch](),
			Title:         "Remove Thread",
			Description:   "Forget a thread, stopping Claude first if it runs.",
			Category:      "Thread",
			Args:          []ArgSpec{threadsArg(), nextThreadArg},
			When:          hasThreadOrCLI,
			Confirm:       "Remove “{thread}”?",
			ConfirmDetail: removeWhat,
			ConfirmLabel:  "Remove thread",
			DynamicConfirmLabel: func(ctx context.Context, _ Context, a Args) string {
				return removeLabel(ctx, b, a)
			},
			// Without a thread Run says what is missing; given several the message counts them.
			ConfirmIf: func(_ context.Context, c Context, a Args) bool {
				_, err := targetThreads(c, a)
				return err == nil && notSelf(c, a, "removing") == nil
			},
			DynamicConfirm: func(ctx context.Context, _ Context, a Args) (string, string) {
				return removeConfirm(ctx, b, o.deletedWith, a, false)
			},
			// The card names every thread that goes, which the user's question names some of.
			CardQuestion: func(ctx context.Context, _ Context, a Args) (string, string) {
				return removeConfirm(ctx, b, o.deletedWith, a, true)
			},
			SpeaksForUser: true,
			// A thread that started it, or started one above it, cleans up after its own work.
			CallersOwn: startedByCaller(b),
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				if err := notSelf(c, a, "removing"); err != nil {
					return Result{}, err
				}
				ids, err := targetThreads(c, a)
				if err != nil {
					return Result{}, err
				}
				// The thread the window shows next (commands_thread_next.go).
				b := withNext(b, o.layout, c, a.String("next"))
				if len(ids) > 1 {
					if a.String("next") != "" {
						ids = focusedLast(o.layout, ids)
					}
					return removeThreads(ctx, b, ids), nil
				}
				id := ids[0]
				if err := b.Remove(ctx, id); err != nil {
					return Result{}, err
				}
				return Result{Message: "removed thread " + id, JSON: oneThread(id)}, nil
			},
		},
		threadMove(r, b, e),
		worktreeList(r),
		threadSearch(r, b),
		threadPin(b),
		threadArchive(b, o.layout),
		threadSnooze(b, o.layout),
		threadSnoozeOptions(b),
		threadUnread(b),
		threadReportCmd(b),
		threadAskCmd(b),
		threadPassUpCmd(b),
		threadRestartCmd(b),
		threadSetupDiscard(b),
		threadShellStopCmd(b),
		threadProjectAdd(r, b),
		threadProjectRemove(r, b),
		threadPRLink(b),
	)...)
}

// canNewLike is when the window offers New thread on this branch (thread.new --like active):
// a thread with a project or a workspace, the rule the GUI's menus
// apply too (gui/frontend/src/lib/threadRow.ts canNewLike): a thread without a project has no
// branch to start on. thread.new --like still copies one from the CLI (a thread in the same home
// directory).
func canNewLike(c Context) bool {
	return hasThread(c) && (c.ActiveView == "" || c.ActiveProjectID != "" || c.ActiveWorkspaceID != "")
}

// callersThread is the thread whose own call c is: an agent's, or a page's that the thread shows.
// The user's window and terminal, and a plugin, are no thread's.
func callersThread(c Context) string {
	if c.Agent || c.Origin == OriginPage {
		return c.CallerThreadID
	}
	return ""
}
