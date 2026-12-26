package api

import (
	"context"
	"errors"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// An act's reply says how far the page's own watches must be before the page hears of it, as
// Settle would, from the moment the act ran; only for an act that ran, and only for a session of
// the page's own. The act itself does not depend on it.
func TestAnActsReplySettlesItsPage(t *testing.T) {
	h, surfaces, _ := newSurfaceServer(t)
	pages := NewPage(nil, "", nil).WithPlugins(h)
	asks, clock := testAsks()
	pages.asks = asks
	srv := httptest.NewServer(asWindow(NewCommand(command.NewRegistry()).WithPageReads(pages).Route().Handler))
	t.Cleanup(srv.Close)
	p := &actingPages{t: t, h: pages, client: codefoundryv1connect.NewCommandServiceClient(srv.Client(), srv.URL), clock: clock}

	var mu sync.Mutex
	var ran time.Time // when the fake last ran a command, not when it asked
	surfaces.Call = func(_ context.Context, c plugin.FrontendCall) (plugin.FrontendResult, error) {
		mu.Lock()
		defer mu.Unlock()
		switch {
		case c.Command == "pr.fail":
			return plugin.FrontendResult{}, errors.New("it failed")
		case c.Command == "pr.merge" && c.ConfirmationID == "":
			return plugin.FrontendResult{Asked: true, Confirmation: &plugin.FrontendConfirmation{ID: "slot", Caller: "Board", Question: plugin.Question{Title: "Merge?"}}}, nil
		case c.ConfirmationID != "" && !c.Approved:
			return plugin.FrontendResult{CommandResult: pluginResult("Action declined", "")}, nil
		}
		ran = time.Now()
		return plugin.FrontendResult{CommandResult: pluginResult("Done", `{"done":true}`)}, nil
	}
	type settle struct {
		session, action string
		began           time.Time
	}
	var settles []settle
	surfaces.Settle = func(_ context.Context, session string, began time.Time, action string) (uint64, error) {
		mu.Lock()
		defer mu.Unlock()
		settles = append(settles, settle{session, action, began})
		return 5, nil
	}
	taken := func() []settle {
		mu.Lock()
		defer mu.Unlock()
		out := settles
		settles = nil
		return out
	}
	invoke := func(req *v1.InvokeCommandRequest) (*v1.InvokeCommandResponse, error) {
		res, err := p.client.Invoke(t.Context(), connect.NewRequest(req))
		if err != nil {
			return nil, err
		}
		return res.Msg, nil
	}

	one, two := pluginRef("one", "b", 3), pluginRef("two", "b", 3)
	defer pages.sessions.hold("of-one", pluginWho(plugin.FrontendCall{Instance: "one", Binding: "b"}))()
	defer pages.sessions.hold("of-two", pluginWho(plugin.FrontendCall{Instance: "two", Binding: "b"}))()

	// An act that ran: the number, from when it ran, for what it is.
	before := time.Now()
	res, err := invoke(&v1.InvokeCommandRequest{Name: "pr.open", Page: one, ArgsJson: "{}", Gesture: true, Settle: "of-one"})
	if err != nil || res.Settled == nil || res.GetSettled() != 5 || res.GetResultJson() != `{"done":true}` {
		t.Fatalf("an act that ran: %v %v", res, err)
	}
	if s := taken(); len(s) != 1 || s[0].session != "of-one" || s[0].action != "pr.open" || s[0].began.Before(before) || s[0].began.After(ran) {
		t.Fatalf("settled %+v, the act ran at %v", s, ran)
	}

	// Another page's session, one that is over, or none: the act runs and answers without one.
	for _, session := range []string{"of-two", "gone", ""} {
		res, err := invoke(&v1.InvokeCommandRequest{Name: "pr.open", Page: one, ArgsJson: "{}", Gesture: true, Settle: session})
		if err != nil || res.Settled != nil || res.GetResultJson() != `{"done":true}` {
			t.Errorf("settle %q: %v %v", session, res, err)
		}
	}
	if s := taken(); len(s) != 0 {
		t.Errorf("settled for another page: %+v", s)
	}

	// An act that fails, or asks, has none; the yes has it, from when the yes ran.
	if _, err := invoke(&v1.InvokeCommandRequest{Name: "pr.fail", Page: one, ArgsJson: "{}", Gesture: true, Settle: "of-one"}); err == nil {
		t.Fatal("pr.fail did not fail")
	}
	asked, err := invoke(&v1.InvokeCommandRequest{Name: "pr.merge", Page: one, ArgsJson: "{}", Gesture: true, Settle: "of-one"})
	q := p.asked(asked, err)
	if asked.Settled != nil {
		t.Fatalf("a question has a number: %v", asked)
	}
	yes := time.Now() // after the question: the act ran later still
	res, err = invoke(&v1.InvokeCommandRequest{Page: one, Answer: &v1.PageAnswer{RequestId: q.GetId(), Allow: true}, Settle: "of-one"})
	if err != nil || res.GetSettled() != 5 {
		t.Fatalf("the yes: %v %v", res, err)
	}
	if s := taken(); len(s) != 1 || s[0].action != "pr.merge" || s[0].began.Before(yes) {
		t.Fatalf("settled %+v for a yes at %v", s, yes)
	}

	// A no runs nothing, and has none.
	asked, err = invoke(&v1.InvokeCommandRequest{Name: "pr.merge", Page: two, ArgsJson: "{}", Gesture: true, Settle: "of-two"})
	q = p.asked(asked, err)
	res, err = invoke(&v1.InvokeCommandRequest{Page: two, Answer: &v1.PageAnswer{RequestId: q.GetId(), Allow: false}, Settle: "of-two"})
	if err != nil || res.Settled != nil {
		t.Fatalf("a no: %v %v", res, err)
	}
	if s := taken(); len(s) != 0 {
		t.Errorf("settled for a failure, a question or a no: %+v", s)
	}
}

// A session is the page's that opened it, until it ends; another stream of the same name does
// not take it over.
func TestPageSessionsAreHeldOnce(t *testing.T) {
	var s pageSessions
	release := s.hold("s", "one")
	again := s.hold("s", "two")
	if got := s.whose("s"); got != "one" {
		t.Fatalf("whose %q, want one", got)
	}
	again()
	if got := s.whose("s"); got != "one" {
		t.Fatalf("the second stream's end let go of the first one's: %q", got)
	}
	release()
	if got := s.whose("s"); got != "" {
		t.Fatalf("whose %q after its end", got)
	}
}
