package command

import (
	"context"
	"fmt"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// createdFocusArg is the focus of a verb that starts a thread (thread.new, thread.fork,
// the pr.* threads): every window moves to the new thread, unless another
// thread created it. A page's bridge sends focus=false unless the page passes it, so a
// page that starts a thread keeps the user's view and its own handler runs.
var createdFocusArg = ArgSpec{Name: "focus", Type: Bool, Default: "true",
	Description: "Select the new thread in every window (--focus=false: no window moves). " +
		"Never for a thread another thread created (created-by): thread open --focus shows one on request"}

// focusCreated emits the FocusThread a thread-starting verb sends for its new thread,
// unless focus is false or another thread created it. A child never takes the user's
// view, --focus or not: an agent creating threads, perhaps woken while the user works
// elsewhere, would otherwise move every window. It is decided here on the created
// thread's CreatedBy, which the daemon stamps, so every thread-starting verb is covered;
// thread.open --focus (explicit) is the way to show one.
//
// This intent, not a commit's LayoutEvent.keyboard_tab, moves the keyboard to the new thread's
// prompt: the daemon's own glue places its tab, with a commit that names no tab for the keyboard,
// and the window may not have the thread yet, which the intent waits for.
func focusCreated(e Emitter, a Args, th *v1.Thread) {
	if !a.Bool("focus") || th.GetCreatedBy() != "" {
		return
	}
	e.Emit(&v1.UiIntent{Intent: &v1.UiIntent_FocusThread_{FocusThread: &v1.UiIntent_FocusThread{ThreadId: th.GetId()}}})
}

// callerPlacement places a thread.new that names no project, worktree, workspace or
// no-project and runs in a thread (its CLI, or a page that thread shows): where that
// thread runs, as like_thread_id (its project set, branch, primary, workspace and mode),
// and no-project for a thread without a project. False when the call is about no thread
// (the CLI outside one, or with --context-thread=; the app always names a placement).
func callerPlacement(ctx context.Context, b ThreadBackend, c Context, req *CreateThreadParams) (bool, error) {
	if c.ActiveView != "" || c.ActiveThreadID == "" {
		return false, nil
	}
	t, err := b.Get(ctx, c.ActiveThreadID, false)
	if err != nil {
		return false, fmt.Errorf("the thread this runs in (%s): %w", c.ActiveThreadID, err)
	}
	if len(t.GetProjectIds()) == 0 && t.GetProjectId() == "" && t.GetWorkspaceId() == "" {
		req.NoProject = true
		return true, nil
	}
	req.LikeThreadID = c.ActiveThreadID
	return true, nil
}

// backgroundSetupArg and draftJSONArg are the GUI composer's: a thread it opens at once,
// and the draft a failed setup hands back. Not for an agent: a caller of the CLI wants
// to know the thread started.
var (
	backgroundSetupArg = ArgSpec{Name: "background-setup", Type: Bool, Internal: ForWindow,
		Description: "Return as soon as the thread exists and set it up in the background; a failure shows in the thread"}
	draftJSONArg = ArgSpec{Name: "draft-json", Type: String, Internal: ForWindow, Description: "The composer's draft, kept until setup ends"}
)
