package command

import (
	"context"
	"fmt"
	"os"
	"reflect"
	"strings"

	"connectrpc.com/connect"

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
const supervisedHelp = "supervised (asks before edits and commands, not read-only ones or thread report(s)/ask/get/list/read, project list)"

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

// createdMessage is the first part of what thread.new and thread.new-like say about the
// thread req made (res): where it runs, its projects, workspace and mode, and what the
// placement did with the primary (docs/notes/workspaces-v2-fix-2-threads.md, finding 7).
// Project ids are named through name.
func createdMessage(req *v1.CreateThreadRequest, res *v1.CreateThreadResponse, name func(string) string) string {
	s := res.GetThread()
	if req.GetBackgroundSetup() {
		return "created thread " + threadLabel(s) + "; it is being set up" // nothing is placed yet
	}
	msg := "created thread " + threadLabel(s) + " in " + s.GetWorktreePath()
	if n := len(s.GetProjectIds()); n > 1 {
		msg += fmt.Sprintf(" (%d projects: %s; thread checkouts lists them)", n, strings.Join(mapNames(s.GetProjectIds(), name), ", "))
	}
	if s.GetWorkspaceId() != "" {
		msg += " (workspace " + s.GetWorkspaceId() + ")"
	}
	if req.GetNoProject() || (req.GetLikeThreadId() != "" && len(s.GetProjectIds()) == 0 && s.GetProjectId() == "" && s.GetWorkspaceId() == "") {
		msg += " (no project)" // also a like of a thread without one
	}
	switch {
	case res.GetMadeWorktree() && res.GetMadeBranch() && s.GetBaseRef() != "":
		msg += " (new worktree from " + s.GetBaseRef() + ")"
	case res.GetMadeWorktree():
		msg += " (new worktree on existing branch " + s.GetBranch() + ")"
	case res.GetExistingWorktree() && res.GetSharedWith() != "":
		msg += " (worktree " + s.GetWorktreePath() + ", shared with " + res.GetSharedWith() + ")"
	case res.GetExistingWorktree():
		msg += " (existing worktree)"
	case s.GetCreatedWorktree():
		msg += " (worktrees on " + s.GetBranch() + ")" // the primary is a folder
	}
	if res.GetWorktreeModeDropped() {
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

// RegisterThreadLifecycle registers thread.new, thread.focus, thread.rename, thread.regenerate-name,
// thread.fork, thread.remove, thread.run-in, thread.pin, thread.archive,
// thread.snooze, thread.unsnooze, and the metadata, flags and restart commands. There is no close or reconnect: a message starts a stopped thread and
// the daemon stops idle ones (docs/notes/thread-lifecycle.md).
func RegisterThreadLifecycle(r *Registry, b ThreadBackend, e Emitter, opts ...ThreadLifecycleOption) error {
	var o threadLifecycleOptions
	for _, opt := range opts {
		opt(&o)
	}
	idArg := ArgSpec{Name: "id", Type: String, Required: true, Context: ContextThread, ID: ThreadID, Description: "Thread id" + IDHelp}
	return r.RegisterAll(
		Command{
			Name:  "thread.new",
			JSON:  reflect.TypeFor[ThreadCreated](),
			Title: "New Thread",
			Description: "Start Claude Code in a worktree (default: the active worktree, else the active project's main worktree, else where the thread this runs in runs), or in a new worktree. " +
				"Inside a thread it copies that thread's projects, branch and mode. " +
				"With no-project it belongs to no project and runs in your home directory.",
			Category:    "Thread",
			Keybindings: []string{"cmd+n"},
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
			When: canStartThread,
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				ws, projects := a.String("workspace"), projectRefs(a.String("projects"))
				unplaced := false
				if a.Bool("no-project") {
					if err := noProjectAlone(a); err != nil {
						return Result{}, err
					}
				} else if a.String("project") == "" && a.Path("worktree") == "" && ws == "" && len(projects) == 0 && a.String("like") == "" {
					unplaced = true
				}
				req := &v1.CreateThreadRequest{
					ProjectId: a.String("project"), WorktreePath: a.Path("worktree"), Model: a.String("model"),
					Effort: a.String("effort"), Name: a.String("name"), InitialPrompt: a.String("prompt"),
					ComposerPrompt: a.String("composer-prompt"), PermissionMode: threadPermissionModes[a.String("permission")],
					WorkspaceId: ws, NoProject: a.Bool("no-project"),
					ProjectIds: projects, LikeThreadId: a.String("like"), NewBranch: a.Bool("new-branch"),
					CreatedBy: a.String("created-by"), Brief: a.String("brief"), Labels: splitList(a.String("labels")),
					Notify: a.Bool("notify") || a.String("notify-group") != "", NotifyGroup: a.String("notify-group"), RequestId: a.String("key"),
					NotifyRepeat:    a.Bool("notify-repeat"),
					BackgroundSetup: a.Bool("background-setup"), DraftJson: a.String("draft-json"),
					// A model or effort from the settings' default, not chosen: a resident's
					// worker defaults may replace it (docs/notes/ember-2-store.md).
					ModelDefaulted:  a.String("model") != "" && !a.Given("model"),
					EffortDefaulted: a.String("effort") != "" && !a.Given("effort"),
				}
				if unplaced {
					// From a thread (its CLI or a page it shows): where that thread runs,
					// unless --created-by= opted out of that thread altogether.
					placed := false
					if !a.Blank("created-by") {
						var err error
						if placed, err = callerPlacement(ctx, b, c, req); err != nil {
							return Result{}, err
						}
					}
					if !placed && a.Blank("created-by") && c.CallerThreadID != "" {
						return Result{}, InvalidArg("created-by", "an empty created-by opts out of the thread this runs in, its placement too; name a project, worktree, workspace or like (or no-project)")
					}
					if !placed {
						return Result{}, InvalidArg("worktree", "a worktree, project, or workspace is required (or no-project)")
					}
					if req.GetNoProject() {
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
					req.BudgetUsd = usd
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
				res, err := b.Create(ctx, connect.NewRequest(req))
				if err != nil {
					return Result{}, err
				}
				s := res.Msg.GetThread()
				if res.Msg.GetReused() {
					return Result{Message: "thread " + threadLabel(s) + " in " + s.GetWorktreePath() +
						" was created earlier for request id " + req.GetRequestId() + "; nothing new started", JSON: ThreadCreated{Thread: publicrecord.Thread(s), Reused: true}}, nil
				}
				focusCreated(e, a, s)
				msg := createdMessage(req, res.Msg, r.projectNamer(ctx))
				// Collision hints, never a refusal: printed on stderr.
				warnings := res.Msg.GetHints()
				if w := o.sentFrom(ctx, c, a.String("compose"), s.GetId()); w != "" {
					warnings = append(warnings, "thread "+s.GetId()+" was made, but "+w)
				}
				if req.GetNotify() {
					msg += "; " + notifyLine(req)
				}
				return Result{Message: msg, JSON: ThreadCreated{Thread: publicrecord.Thread(s)}, Warnings: warnings}, nil
			},
		},
		threadNewLike(r, b, e, o),
		Command{
			Name:         "thread.focus",
			JSON:         reflect.TypeFor[EmitResult](),
			NoPalette:    true,
			Title:        "Focus Thread",
			Description:  "Show a thread in every connected window: the shell window switches to the thread's space and focuses its tab, opening it when it is closed (thread.open --focus).",
			Category:     "Thread",
			NoKeybinding: true,
			Args:         []ArgSpec{idArg},
			When:         hasThread,
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				if err := r.known(ctx, ThreadID, a.String("id")); err != nil {
					return Result{}, err
				}
				archived := false
				if res, err := b.Get(ctx, connect.NewRequest(&v1.GetThreadRequest{Id: a.String("id")})); err == nil {
					archived = res.Msg.GetThread().GetArchivedAt() != nil
				}
				tab, err := o.focusThreadTab(ctx, a.String("id"), archived)
				if err != nil {
					return Result{}, err
				}
				// Explicit: asked for, so the window selects even a child hidden from the
				// sidebar (docs/notes/child-never-takes-view.md).
				sent := EmitTo(e, &v1.UiIntent{Intent: &v1.UiIntent_FocusThread_{FocusThread: &v1.UiIntent_FocusThread{ThreadId: a.String("id"), Explicit: true}}})
				res := sent.Result()
				if tab != "" {
					res.Message = tab + sent.windows()
				}
				return res, nil
			},
		},
		Command{
			Name:        "thread.rename",
			JSON:        NoJSON,
			Title:       "Rename Thread",
			Description: "Set the thread's name. Turns off automatic naming.",
			Category:    "Thread",
			// cmd+r is tab.rename since the shell: on a thread's tab it renames the thread here.
			Args: []ArgSpec{idArg, {Name: "name", Type: String, Required: true, Positional: true, Description: "New name"}},
			When: hasThread,
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				res, err := b.Rename(ctx, connect.NewRequest(&v1.RenameThreadRequest{Id: a.String("id"), Name: a.String("name")}))
				if err != nil {
					return Result{}, err
				}
				return Result{Message: "renamed thread " + threadLabel(res.Msg.GetThread())}, nil
			},
		},
		Command{
			Name:        "thread.regenerate-name",
			JSON:        threadRecord,
			NoIndex:     true,
			Title:       "Regenerate Thread Name",
			Description: "Name the thread again by its overall task, from its first message and latest turns.",
			Category:    "Thread",
			Args:        []ArgSpec{idArg},
			When:        hasThread,
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				res, err := b.RegenerateName(ctx, connect.NewRequest(&v1.RegenerateNameRequest{Id: a.String("id")}))
				if err != nil {
					return Result{}, err
				}
				return Result{Message: "renamed thread " + threadLabel(res.Msg.GetThread()), JSON: publicrecord.Thread(res.Msg.GetThread())}, nil
			},
		},
		Command{
			Name:        "thread.fork",
			JSON:        threadRecord,
			Title:       "Fork Thread",
			Description: "Start a new thread that continues this thread's conversation, all of it or, with at, up to and including one finished turn. The fork works in this thread's checkouts as they are now: files are never rewound to that turn.",
			Category:    "Thread",
			Args: []ArgSpec{idArg, {Name: "name", Type: String, Description: "Name for the fork"}, {
				Name: "at", Type: String,
				Description: "A finished turn to fork from: its turn end's item id, or its #ordinal (a \"turn end\" line of thread items). " +
					"The fork's conversation and timeline end with that turn; later turns, and items placed after it, are left out (default: the whole conversation)",
			}, createdFocusArg},
			When: hasThread,
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				res, err := b.Fork(ctx, connect.NewRequest(&v1.ForkThreadRequest{Id: a.String("id"), Name: a.String("name"), At: a.String("at")}))
				if err != nil {
					return Result{}, err
				}
				s := res.Msg.GetThread()
				focusCreated(e, a, s)
				return Result{Message: "forked " + a.String("id") + " into " + threadLabel(s), JSON: publicrecord.Thread(s)}, nil
			},
		},
		Command{
			Name:         "thread.remove",
			JSON:         reflect.TypeFor[pageapi.ThreadBatch](),
			Title:        "Remove Thread",
			Description:  "Forget a thread, stopping Claude first if it runs.",
			Category:     "Thread",
			Args:         []ArgSpec{positional(optionalID(idArg)), threadIDsArg, nextThreadArg},
			When:         hasThreadOrCLI,
			Confirm:      "Remove thread {id}? " + removeOneWhat,
			ConfirmLabel: "Remove",
			// Without a thread Run says what is missing; with ids the message counts them.
			ConfirmIf: func(_ context.Context, c Context, a Args) bool {
				_, err := targetThreads(a)
				return err == nil && notSelf(c, a, "removing") == nil
			},
			DynamicConfirm: func(ctx context.Context, _ Context, a Args) string { return removeConfirm(ctx, b, o.pagesRoot, a) },
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				if err := notSelf(c, a, "removing"); err != nil {
					return Result{}, err
				}
				ids, err := targetThreads(a)
				if err != nil {
					return Result{}, err
				}
				// The thread the window shows next (commands_thread_next.go).
				b := withNext(b, o.layout, c, a.String("next"))
				if a.Has("ids") {
					if a.String("next") != "" {
						ids = focusedLast(o.layout, ids)
					}
					return removeThreads(ctx, b, ids), nil
				}
				id := ids[0]
				if _, err := b.Remove(ctx, connect.NewRequest(&v1.RemoveThreadRequest{Id: id})); err != nil {
					return Result{}, err
				}
				return Result{Message: "removed thread " + id, JSON: oneThread(id)}, nil
			},
		},
		threadRunIn(b, idArg),
		threadMove(r, b, idArg),
		threadMoveOpen(e, idArg),
		threadCheckouts(r, b),
		threadPrompts(r, b),
		threadSearch(r, b),
		threadPin(b, idArg),
		threadArchive(b, idArg, o.layout),
		threadSnooze(b, idArg, o.layout),
		threadSnoozeDefault(b, idArg),
		threadUnsnooze(b, idArg),
		threadSnoozeEvents(r, b, idArg),
		threadUnread(b, idArg),
		threadGet(r, b, idArg),
		threadLabelCmd(b, idArg),
		threadReportCmd(b, idArg),
		threadAskCmd(b, idArg),
		threadPassUpCmd(b),
		threadBudgetCmd(b, idArg),
		threadRestartCmd(b, idArg),
		threadSetupRetry(b, idArg),
		threadSetupCancel(b, idArg),
		threadSetupDiscard(b, idArg),
		threadShellStopCmd(b, idArg),
		threadStopWaitingCmd(b, idArg),
		threadWorkspaceCmd(b, idArg),
		threadProjectAdd(b, idArg),
		threadProjectRemove(b, idArg),
		threadPRLink(b, idArg),
		threadReseedCmd(b, idArg),
	)
}
