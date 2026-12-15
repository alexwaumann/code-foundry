package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/page"
)

// ArtifactNavigator shares the installed frontend's PR validation, caches
// and tab placement without needing a plugin instance or linked thread.
type ArtifactNavigator interface {
	NavigateArtifact(ctx context.Context, caller, name, args string) (json.RawMessage, error)
}

func (h *Page) WithArtifactNavigation(n ArtifactNavigator) *Page { h.navigation = n; return h }

func (h *Page) navigateArtifact(ctx context.Context, doc page.ArtifactDocument, caller string, q *v1.InvokeArtifactActionRequest, stream *connect.ServerStream[v1.ArtifactActionResponse]) error {
	if h.navigation == nil {
		return connect.NewError(connect.CodeUnimplemented, nil)
	}
	var args map[string]any
	if len(q.ArgsJson) > 8<<10 || json.Unmarshal([]byte(q.ArgsJson), &args) != nil || args == nil {
		return connect.NewError(connect.CodeInvalidArgument, errors.New("invalid navigation arguments"))
	}
	key, _ := json.Marshal(args) // the same whatever the order of its members
	slot, finish, err := h.actions.begin(doc.DocumentID, q.Command+" "+string(key))
	if err != nil {
		return err
	}
	defer finish()

	check := func() error { return h.store.CheckArtifactUse(ctx, doc) }
	resolve := func() (json.RawMessage, error) {
		attempt, cancel := context.WithTimeout(ctx, 15*time.Second)
		defer cancel()
		data, err := h.navigation.NavigateArtifact(attempt, caller, q.Command, q.ArgsJson)
		if lost := check(); lost != nil {
			return nil, pageError(lost)
		}
		if err != nil || !json.Valid(data) {
			return nil, connect.NewError(connect.CodeFailedPrecondition, errors.New("pull request destination unavailable"))
		}
		return data, nil
	}
	data, err := resolve()
	if err != nil {
		return err
	}
	if q.Command == "pr.show" || q.Command == "pr.diff.show" {
		// Never return a tab, pane, or thread identifier to the caller.
		var tab struct {
			Existing bool `json:"existing"`
			Focused  bool `json:"focused"`
		}
		if json.Unmarshal(data, &tab) != nil {
			return connect.NewError(connect.CodeInternal, errors.New("invalid tab result"))
		}
		raw, _ := json.Marshal(tab)
		return stream.Send(&v1.ArtifactActionResponse{Value: &v1.ArtifactActionResponse_DataJson{DataJson: string(raw)}})
	}

	// The shell keeps the destination and the user's choice private. Keep the
	// original call alive while a chooser or external link prompt is visible.
	nav := &v1.ArtifactNavigation{DataJson: string(data)}
	if strings.HasPrefix(q.Command, "pr.thread.") || q.Command == "pr.link.open" {
		nav.Id = h.actions.question(slot)
	}
	if err := stream.Send(&v1.ArtifactActionResponse{Value: &v1.ArtifactActionResponse_Navigation{Navigation: nav}}); err != nil {
		return err
	}
	if nav.Id == "" {
		return nil
	}
	if err := slot.wait(ctx); err != nil {
		return err
	}
	if err := check(); err != nil {
		return pageError(err)
	}
	// Only side-effect-free destinations may be resolved twice. A GitHub
	// refresh may have removed a link during the confirmation.
	if q.Command == "pr.link.open" {
		current, err := resolve()
		if err != nil {
			return err
		}
		if !bytes.Equal(current, data) {
			return connect.NewError(connect.CodeFailedPrecondition, errors.New("pull request link changed"))
		}
	}
	return stream.Send(&v1.ArtifactActionResponse{Value: &v1.ArtifactActionResponse_DataJson{DataJson: "null"}})
}
