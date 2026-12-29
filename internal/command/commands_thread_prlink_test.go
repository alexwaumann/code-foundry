package command_test

import (
	"context"
	"errors"
	"testing"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// pageClickIn is a page's act after a click, beside thread ("" for none).
func pageClickIn(thread string) command.Context {
	return command.Context{Origin: command.OriginPage, AfterClick: true, ActiveThreadID: thread}
}

// thread.pr.link: the request (the active thread by default), the message for a new link, for
// one the thread has, and for one taken off (--linked=false), and refusals passed through.
func TestThreadPRLink(t *testing.T) {
	has := &v1.Thread{Name: "fix", LinkedPullRequests: []*v1.LinkedPullRequest{{Slug: "o/r", Number: 5, Url: "https://github.com/o/r/pull/5"}}}
	tests := []struct {
		name     string
		ctx      command.Context
		args     map[string]string
		current  *v1.Thread
		linkErr  error
		wantReq  any
		wantMsg  string
		wantErr  error
		wantCode connect.Code
		wantPage pageapi.ErrorCode
	}{
		{name: "the active thread", ctx: command.Context{ActiveThreadID: "s-c"}, args: map[string]string{"repo": "o/r", "number": "7"}, current: has,
			wantReq: command.LinkThreadPullRequestParams{ID: "s-c", PullRequest: "o/r#7"}, wantMsg: "linked o/r#7 to thread fix (s-c)"},
		{name: "already linked: a quiet success", args: map[string]string{"thread": "s-c", "repo": "O/R", "number": "5"}, current: has,
			wantReq: command.LinkThreadPullRequestParams{ID: "s-c", PullRequest: "O/R#5"}, wantMsg: "thread fix (s-c) already has o/r#5 linked"},
		{name: "taken off", args: map[string]string{"thread": "s-c", "repo": "o/r", "number": "5", "linked": "false"}, current: has,
			wantReq: command.LinkThreadPullRequestParams{ID: "s-c", PullRequest: "o/r#5", Off: true}, wantMsg: "took o/r#5 off thread fix (s-c); it stays off"},
		{name: "off when it was not there: a quiet success", args: map[string]string{"thread": "s-c", "repo": "o/r", "number": "9", "linked": "false"}, current: has,
			wantReq: command.LinkThreadPullRequestParams{ID: "s-c", PullRequest: "o/r#9", Off: true}, wantMsg: "thread fix (s-c) had no o/r#9 linked; it stays off"},
		{name: "not owner/name", args: map[string]string{"thread": "s-c", "repo": "o/r/x", "number": "1"}, current: has, wantErr: command.ErrInvalidArgs},
		{name: "number 0", args: map[string]string{"thread": "s-c", "repo": "o/r", "number": "0"}, current: has, wantErr: command.ErrInvalidArgs},
		// A page names the thread that the user picked in it, by its whole id, after a click; the
		// page's own thread is not one they picked. Otherwise it asks (ask).
		{name: "a page names the thread that the user picked", ctx: pageClickIn("s-other"), args: map[string]string{"thread": "s-c", "repo": "o/r", "number": "7"}, current: has,
			wantReq: command.LinkThreadPullRequestParams{ID: "s-c", PullRequest: "o/r#7"}, wantMsg: "linked o/r#7 to thread fix (s-c)"},
		{name: "a page's own thread is no pick", ctx: pageClickIn("s-c"), args: map[string]string{"repo": "o/r", "number": "7"}, current: has, wantErr: command.ErrInvalidArgs},
		{name: "a page names a whole id", ctx: pageClickIn(""), args: map[string]string{"thread": "c", "repo": "o/r", "number": "7"}, current: has, wantErr: command.ErrInvalidArgs},
		{name: "a page without a click", ctx: command.Context{Origin: command.OriginPlugin}, args: map[string]string{"thread": "s-c", "repo": "o/r", "number": "7"}, current: has,
			wantPage: pageapi.Gesture},
		{name: "a refusal passes through", args: map[string]string{"thread": "s-c", "repo": "o/r", "number": "1"}, current: has, linkErr: connect.NewError(connect.CodeFailedPrecondition, errors.New("archived")),
			wantCode: connect.CodeFailedPrecondition},
		{name: "no thread in the GUI", ctx: command.Context{Window: true, ActiveView: "pullrequests"}, args: map[string]string{"repo": "o/r", "number": "1"}, wantErr: command.ErrInvalidArgs},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, b, _ := newLifecycleRegistry(t)
			if tt.current != nil {
				b.Current = proto.CloneOf(tt.current)
			}
			b.LinkErr = tt.linkErr
			res, err := reg.Invoke(context.Background(), tt.ctx, "thread.pr.link", tt.args)
			switch {
			case tt.wantPage != "":
				if errCode(err) != tt.wantPage {
					t.Fatalf("err = %v, want %s", err, tt.wantPage)
				}
				return
			case tt.wantErr != nil:
				if !errors.Is(err, tt.wantErr) {
					t.Fatalf("err = %v, want %v", err, tt.wantErr)
				}
				return
			case tt.wantCode != 0:
				if connect.CodeOf(err) != tt.wantCode {
					t.Fatalf("err = %v, want code %v", err, tt.wantCode)
				}
				return
			case err != nil:
				t.Fatal(err)
			}
			if res.Message != tt.wantMsg {
				t.Errorf("message = %q, want %q", res.Message, tt.wantMsg)
			}
			if reqs := b.Requests(); len(reqs) == 0 || !commandtest.Equal(reqs[len(reqs)-1], tt.wantReq) {
				t.Errorf("requests = %v, want %v last", reqs, tt.wantReq)
			}
		})
	}
}
