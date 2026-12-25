package api

import (
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// A trusted HTML page built for an earlier version that reads by a name from before 1.0.0 learns
// the name of now, with the refusal it had before.
func TestArtifactReadByAnEarlierName(t *testing.T) {
	e := newPageEnv(t)
	h := NewPage(e.store, e.root, nil).WithResources(&artifactProvider{})
	q := &v1.ArtifactResourceQuery{Path: "board.html", Resource: "plugin.get", ArgsJson: "{}"}
	_, err := h.ReadArtifactResource(t.Context(), connect.NewRequest(&v1.ReadArtifactResourceRequest{Query: q}))
	if connect.CodeOf(err) != connect.CodeInvalidArgument ||
		!strings.HasSuffix(err.Error(), "unavailable artifact resource; `plugin.get` is now `plugin.list <plugin>`") {
		t.Errorf("read plugin.get: %v", err)
	}
}
