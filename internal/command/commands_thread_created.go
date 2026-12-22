package command

import (
	"context"
	"fmt"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// createdFocusArg is the focus of a verb that starts a thread (thread.new, thread.fork,
// the pr.* threads, theme.ask): every window moves to the new thread, unless another
// thread created it (docs/notes/child-never-takes-view.md). A page's bridge sends
// focus=false unless the page passes it, so a page that starts a thread keeps the user's
// view and its own handler runs (docs/notes/bridge-fix-c-gui.md).
var createdFocusArg = ArgSpec{Name: "focus", Type: Bool, Default: "true",
	Description: "Select the new thread in every window (--focus=false: no window moves). " +
		"Never for a thread another thread created (created-by): thread focus shows one on request"}

// focusCreated emits the FocusThread a thread-starting verb sends for its new thread,
// unless focus is false or another thread created it. A child never takes the user's
// view, --focus or not: an agent creating threads, perhaps woken while the user works
// elsewhere, would otherwise move every window. It is decided here on the created
// thread's CreatedBy, which the daemon stamps, so every thread-starting verb is covered;
// thread.focus (explicit) is the way to show one.
func focusCreated(e Emitter, a Args, th *v1.Thread) {
	if !a.Bool("focus") || th.GetCreatedBy() != "" {
		return
	}
	e.Emit(&v1.UiIntent{Intent: &v1.UiIntent_FocusThread_{FocusThread: &v1.UiIntent_FocusThread{ThreadId: th.GetId()}}})
}

// callerPlacement places a thread.new that names no project, worktree, workspace or
// no-project and runs in a thread (its CLI, or a page that thread shows): where that
// thread runs, as like_thread_id (its project set, branch, primary, workspace and mode;
// docs/notes/workspaces-v2-1-threads.md), and no-project for a thread without a project.
// False when the call runs in no thread (the
// CLI outside one; the app always names a placement).
func callerPlacement(ctx context.Context, b ThreadBackend, c Context, req *v1.CreateThreadRequest) (bool, error) {
	if c.ActiveView != "" || c.CallerThreadID == "" {
		return false, nil
	}
	res, err := b.Get(ctx, connect.NewRequest(&v1.GetThreadRequest{Id: c.CallerThreadID}))
	if err != nil {
		return false, fmt.Errorf("the thread this runs in (%s): %w", c.CallerThreadID, err)
	}
	t := res.Msg.GetThread()
	if len(t.GetProjectIds()) == 0 && t.GetProjectId() == "" && t.GetWorkspaceId() == "" {
		req.NoProject = true
		return true, nil
	}
	req.LikeThreadId = c.CallerThreadID
	return true, nil
}

// backgroundSetupArg and draftJSONArg are the GUI composer's: a thread it opens at once,
// and the draft a failed setup hands back (docs/notes/instant-threads-1-daemon.md). Not
// for an agent: a caller of the CLI wants to know the thread started.
var (
	backgroundSetupArg = ArgSpec{Name: "background-setup", Type: Bool, Internal: ForWindow,
		Description: "Return as soon as the thread exists and set it up in the background; a failure shows in the thread"}
	draftJSONArg = ArgSpec{Name: "draft-json", Type: String, Internal: ForWindow, Description: "The composer's draft, kept until setup ends"}
)
