package plugin

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// A worktree surface that draws the app's Diff tabs gets the checkout as its target:
// "worktree:<path>", or "worktree:<frame>:<path>" for a tab that a thread framed. The frame is
// whatever tells that tab from the others of the checkout (surfaces/diffTarget.ts), so each Diff
// tab is an instance of its own, with its own saved values. The page is not told of it: the
// app's band above the page says who framed the tab. In a tab of the plugin's own the surface has
// no target, and shows the checkout of what is selected (scopeOf).

var worktreeFrame = regexp.MustCompile(`^[^/:[:cntrl:]]+$`)

const maxFrame = 2048

// cutFrame is the frame and the path in a worktree target's value.
func cutFrame(value string) (frame, path string) {
	if frame, path, ok := strings.Cut(value, ":"); ok && !strings.HasPrefix(value, "/") {
		return frame, path
	}
	return "", value
}

func parseWorktree(value string) (pluginsdk.UiContext, error) {
	frame, path := cutFrame(value)
	if !cleanPath(path) || (path != value && (len(frame) > maxFrame || !worktreeFrame.MatchString(frame))) {
		return pluginsdk.UiContext{}, fmt.Errorf("%w: expected the absolute path of a checkout", ErrInvalidArgument)
	}
	return pluginsdk.UiContext{WorktreePath: path}, nil
}

// placeWorktree adds the checkout's project and the tab's thread. A path that is no registered
// checkout has no project.
func (m *Manager) placeWorktree(value string, model pluginsdk.UiContext, uctx command.Context) (string, pluginsdk.UiContext) {
	frame, path := cutFrame(value)
	if t, ok := m.factEnv(uctx).thread(); ok {
		model.ThreadID = t.ID
	}
	if m.opts.Facts != nil {
		if project, root, inside := m.opts.Facts.Checkout(path); root == path && inside == "" {
			model.ProjectID = project
		}
	}
	return scopeID(pluginsdk.ScopeWorktree, path, model.ThreadID, model.ProjectID, frame), model
}

func openWorktree(_ *Manager, model *pluginsdk.UiContext) error {
	if model.ProjectID == "" {
		return fmt.Errorf("%w: no project has a checkout at %s", ErrFailedPrecondition, model.WorktreePath)
	}
	return nil
}

// scopeID is the id of a scope whose context has more than path: that is in the id too.
func scopeID(scope, path string, more ...string) string {
	b, _ := json.Marshal(more)
	sum := sha256.Sum256(b)
	return fmt.Sprintf("%s:%x:%s", scope, sum[:6], path)
}
