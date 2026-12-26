package api

import (
	"strings"
	"testing"

	"connectrpc.com/connect"
)

// A trusted HTML page built for an earlier version that reads by a name from before 1.0.0 learns
// the name of now, with the refusal it had before.
func TestArtifactReadByAnEarlierName(t *testing.T) {
	e := newPageEnv(t)
	client, _ := pageReadsOf(t, NewPage(e.store, e.root, nil).WithResources(&artifactProvider{}))
	_, err := client.Invoke(t.Context(), htmlRead(htmlRef("board.html", "", ""), "plugin.get", "{}"))
	if connect.CodeOf(err) != connect.CodeInvalidArgument ||
		!strings.HasSuffix(err.Error(), "unavailable artifact resource; `plugin.get` is now `plugin.list <plugin>`") {
		t.Errorf("read plugin.get: %v", err)
	}
}
