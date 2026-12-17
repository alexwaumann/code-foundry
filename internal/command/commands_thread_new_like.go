package command

import (
	"context"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
)

// threadNewLike is thread.new-like, "New thread on this branch"
// (docs/notes/workspaces-v2-handoff.md §6): a new thread with the source thread's
// project set, branch, primary, workspace reference and mode, through
// CreateThreadRequest.like_thread_id (thread new --like). Only the prompt and the
// Claude options are new; project picks another primary among the source's checkouts.
// The GUI presents it as the composer prefilled from the thread; sent from a composer tab
// (--compose), the thread's tab takes its place and a draft sent ends, as thread.new's.
func threadNewLike(r *Registry, b ThreadBackend, e Emitter, o threadLifecycleOptions) Command {
	return Command{
		Name:         "thread.new-like",
		JSON:         threadRecord,
		NoIndex:      true,
		Title:        "New thread on this branch",
		Description:  "Start a new thread with this thread's projects, branch, primary, workspace and mode (thread new --like).",
		Category:     "Thread",
		NoKeybinding: true,
		Args: []ArgSpec{
			{Name: "id", Type: String, Required: true, Positional: true, Context: ContextThread, ID: ThreadID, Description: "Thread id of the thread to copy" + IDHelp},
			{Name: "project", Type: String, Description: "Where it runs: one of its projects, or workspace (default: the thread's own)"},
			{Name: "model", Type: Enum, Enum: ThreadModels, Description: "As thread new's"},
			{Name: "effort", Type: Enum, Enum: ThreadEfforts, Description: "As thread new's"},
			{Name: "permission", Type: Enum, Enum: ThreadPermissions, Default: "auto", Description: "As thread new's"},
			{Name: "prompt", Type: String, FileOrStdin: true, Description: "The first message" + FileInput},
			{Name: "composer-prompt", Type: String, Description: "The GUI composer's text of prompt with its tag tokens, kept on the first message for display (the GUI sets it)"},
			backgroundSetupArg, draftJSONArg,
			{Name: "attachments", Type: String, Description: "Comma-separated image or PDF paths from StageAttachment, appended to the prompt"},
			{Name: "name", Type: String, Description: "Thread name"},
			createdFocusArg, composeArg,
		},
		When: canNewLike,
		Run: func(ctx context.Context, c Context, a Args) (Result, error) {
			req := &v1.CreateThreadRequest{
				LikeThreadId: a.String("id"), ProjectId: a.String("project"),
				Model: a.String("model"), Effort: a.String("effort"), Name: a.String("name"),
				InitialPrompt: a.String("prompt"), ComposerPrompt: a.String("composer-prompt"),
				PermissionMode: threadPermissionModes[a.String("permission")], Attachments: splitList(a.String("attachments")),
				// As thread.new: a model or effort from the settings' default, not chosen.
				ModelDefaulted:  a.String("model") != "" && !a.Given("model"),
				EffortDefaulted: a.String("effort") != "" && !a.Given("effort"),
				BackgroundSetup: a.Bool("background-setup"), DraftJson: a.String("draft-json"),
			}
			if err := o.checkComposer(a.String("compose")); err != nil {
				return Result{}, err
			}
			res, err := b.Create(ctx, connect.NewRequest(req))
			if err != nil {
				return Result{}, err
			}
			s := res.Msg.GetThread()
			focusCreated(e, a, s)
			// Collision hints, never a refusal: the source thread works there too.
			warnings := res.Msg.GetHints()
			if w := o.sentFrom(ctx, c, a.String("compose"), s.GetId()); w != "" {
				warnings = append(warnings, "thread "+s.GetId()+" was made, but "+w)
			}
			return Result{Message: createdMessage(req, res.Msg, r.projectNamer(ctx)), JSON: publicrecord.Thread(s), Warnings: warnings}, nil
		},
	}
}

// canNewLike is thread.new-like's availability: a thread, and in the GUI (an active
// view) one with a project or a workspace, the rule the GUI's menus apply too
// (gui/frontend/src/lib/threadRow.ts canNewLike): a thread without a project has no
// branch to start on. The CLI still copies one (a thread in the same home directory).
func canNewLike(c Context) bool {
	return hasThread(c) && (c.ActiveView == "" || c.ActiveProjectID != "" || c.ActiveWorkspaceID != "")
}
