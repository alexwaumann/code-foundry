package plugin

import (
	"encoding/json"
	"errors"
	"fmt"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A command's failure reaches the plugin with the protocol's code, and one with the page's code
// carries it in its data as a read's does: a plugin tells "the user closed the dialog" (declined)
// from a failure.
func TestInvokeErrorCarriesThePageCode(t *testing.T) {
	tests := []struct {
		name     string
		err      error
		code     int
		pageCode pageapi.ErrorCode
	}{
		{"the user closed the dialog", command.Failed(pageapi.Errorf(pageapi.Declined, "the user closed the merge dialog")), pluginsdk.CodeInternal, pageapi.Declined},
		{"what the user started goes on", fmt.Errorf("merge: %w", command.Failed(pageapi.Errorf(pageapi.Running, "still running"))), pluginsdk.CodeInternal, pageapi.Running},
		{"no window", command.Failed(pageapi.Errorf(pageapi.Unavailable, "no app window is open")), pluginsdk.CodeUnavailable, pageapi.Unavailable},
		{"a second question", command.Failed(pageapi.Errorf(pageapi.TooMany, "Notes has a question open already")), pluginsdk.CodeUnavailable, pageapi.TooMany},
		// Both kinds of refusal keep the protocol's code, and the data says whether it passes.
		{"not here", command.NotApplicable("git.push: %w: repository has no remote", command.ErrNotApplicable), pluginsdk.CodeUnavailable, pageapi.NotApplicable},
		{"not the caller's", &command.AbsentError{Name: "palette.open", Why: "palette.open is the app's own", Internal: true}, pluginsdk.CodeUnavailable, pageapi.NotApplicable},
		{"a plugin that does not run", pluginDown("plugin x is failed"), pluginsdk.CodeUnavailable, pageapi.Unavailable},
		{"a bad argument", command.InvalidArg("head", "head must be a full commit SHA"), pluginsdk.CodeInvalidParams, ""},
		{"anything else", errors.New("boom"), pluginsdk.CodeInternal, ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var e *pluginsdk.Error
			if !errors.As(invokeError(tt.err), &e) {
				t.Fatalf("not a protocol error: %v", invokeError(tt.err))
			}
			var data struct {
				Code pageapi.ErrorCode `json:"code"`
			}
			if len(e.Data) > 0 {
				if err := json.Unmarshal(e.Data, &data); err != nil {
					t.Fatal(err)
				}
			}
			if e.Code != tt.code || data.Code != tt.pageCode || e.Message != tt.err.Error() {
				t.Errorf("error = %d %q, data %s; want %d with code %q and the error's words", e.Code, e.Message, e.Data, tt.code, tt.pageCode)
			}
		})
	}
}
