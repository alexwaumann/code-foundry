//go:build go1.25

// connect, in data_test.go, is newer than the Go that go.mod asks of plugins.

package pluginsdk

import (
	"context"
	"encoding/json"
	"maps"
	"testing"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// Ask gives dialog.show the question as a backend's call takes it, and the host's answer back as
// it came: a button, how the user closed it, or what kept it from them, with its code.
func TestAskTakesTheQuestionAndGivesTheAnswer(t *testing.T) {
	no := false
	full := pageapi.DialogShowArgs{
		Title: "Send the report?", Subtitle: "Weekly", Text: "It goes to **the team**.",
		Notice:      &pageapi.DialogNotice{Tone: pageapi.ToneWarning, Text: "It cannot be taken back."},
		Buttons:     []pageapi.DialogButton{{ID: "draft", Label: "Keep as draft"}, {ID: "send", Label: "Send", Destructive: true}},
		CancelLabel: "Not now", Position: pageapi.DialogCenter, DismissOnOutsideClick: &no, DismissOnEscape: &no,
	}
	tests := []struct {
		name   string
		q      pageapi.DialogShowArgs
		args   map[string]string
		answer func() (any, error)
		want   pageapi.QuestionResult
		code   pageapi.ErrorCode
	}{
		{
			name: "every option, pressed", q: full,
			args: map[string]string{
				"title": "Send the report?", "subtitle": "Weekly", "text": "It goes to **the team**.",
				"notice-tone": "warning", "notice-text": "It cannot be taken back.",
				"buttons":      `[{"id":"draft","label":"Keep as draft"},{"id":"send","label":"Send","destructive":true}]`,
				"cancel-label": "Not now", "position": "center", "dismiss-on-outside-click": "false", "dismiss-on-escape": "false",
			},
			answer: func() (any, error) {
				return InvokeResult{CommandResult: CommandResult{JSON: json.RawMessage(`{"status":"resolved","data":{"button":"send"}}`)}}, nil
			},
			want: pageapi.QuestionResult{Status: pageapi.DialogResolved, Data: &pageapi.QuestionChoice{Button: "send"}},
		},
		{
			name: "only what is needed, closed", q: pageapi.DialogShowArgs{Title: "Greet?", Buttons: []pageapi.DialogButton{{ID: "yes", Label: "Greet"}}},
			args: map[string]string{"title": "Greet?", "buttons": `[{"id":"yes","label":"Greet"}]`},
			answer: func() (any, error) {
				return InvokeResult{CommandResult: CommandResult{JSON: json.RawMessage(`{"status":"cancelled","reason":"escape"}`)}}, nil
			},
			want: pageapi.QuestionResult{Status: pageapi.DialogCancelled, Reason: pageapi.CancelledByEscape},
		},
		{
			name: "another question open", q: pageapi.DialogShowArgs{Title: "Greet?", Buttons: []pageapi.DialogButton{{ID: "yes", Label: "Greet"}}},
			args: map[string]string{"title": "Greet?", "buttons": `[{"id":"yes","label":"Greet"}]`},
			answer: func() (any, error) {
				return nil, hostkit.DataError(pageapi.TooMany, "Hello has a question open already")
			},
			code: pageapi.TooMany,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var got InvokeParams
			h := newHost(connect(t, hostkit.ConnOptions{Handle: func(_ context.Context, method string, params json.RawMessage) (any, error) {
				if method != hostkit.MethodHostInvoke || json.Unmarshal(params, &got) != nil {
					t.Errorf("%s %s", method, params)
				}
				return tt.answer()
			}}))
			res, err := Ask(t.Context(), h, tt.q)
			if got.Command != "dialog.show" || !maps.Equal(got.Args, tt.args) {
				t.Errorf("invoked %s %v, want dialog.show %v", got.Command, got.Args, tt.args)
			}
			if code := pageapi.CodeOf(err); code != tt.code {
				t.Fatalf("error %v (%s), want %q", err, code, tt.code)
			}
			if res.Status != tt.want.Status || res.Reason != tt.want.Reason || (res.Data == nil) != (tt.want.Data == nil) || res.Data != nil && *res.Data != *tt.want.Data {
				t.Errorf("answer %+v, want %+v", res, tt.want)
			}
		})
	}
}
