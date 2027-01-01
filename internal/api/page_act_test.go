package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/page"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/request"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// actingPages is the window's CommandService for the pages of e, whose actions run with reg's
// commands, and the clock of their questions. live says which threads are there and not archived.
type actingPages struct {
	t      *testing.T
	h      *Page
	client codefoundryv1connect.CommandServiceClient
	clock  *fakeClock
}

func newActingPages(t *testing.T, e pageEnv, reg *command.Registry, live LiveThread) *actingPages {
	t.Helper()
	h := NewPage(e.store, e.root, nil).WithArtifactActions(actionsOver(t, reg), live)
	asks, clock := testAsks()
	h.asks = asks
	srv := httptest.NewServer(asWindow(NewCommand(command.NewRegistry()).WithPageReads(h).Route().Handler))
	t.Cleanup(srv.Close)
	return &actingPages{t: t, h: h, client: codefoundryv1connect.NewCommandServiceClient(srv.Client(), srv.URL), clock: clock}
}

// act is the page's act of name after a click in it, for thread.
func (p *actingPages) act(ref *v1.PageRef, name, args, thread string, yes bool) (*v1.InvokeCommandResponse, error) {
	req := &v1.InvokeCommandRequest{Name: name, Page: ref, ArgsJson: args, Gesture: true, Yes: yes}
	if thread != "" {
		req.Context = &v1.UiContext{ActiveThreadId: thread}
	}
	res, err := p.client.Invoke(p.t.Context(), connect.NewRequest(req))
	if err != nil {
		return nil, err
	}
	return res.Msg, nil
}

// answer is the user's answer to question id of the page ref.
func (p *actingPages) answer(ref *v1.PageRef, id string, allow bool) (*v1.InvokeCommandResponse, error) {
	res, err := p.client.Invoke(p.t.Context(), connect.NewRequest(&v1.InvokeCommandRequest{Page: ref, Answer: &v1.PageAnswer{RequestId: id, Allow: allow}}))
	if err != nil {
		return nil, err
	}
	return res.Msg, nil
}

// asked is the question of a page's act, which has nothing else.
func (p *actingPages) asked(res *v1.InvokeCommandResponse, err error) *v1.PageQuestion {
	p.t.Helper()
	q := res.GetAsked()
	if err != nil || q.GetId() == "" || res.GetMessage() != "" || res.GetResultJson() != "" || res.GetExitCode() != 0 {
		p.t.Fatalf("want a question, got %v %v", res, err)
	}
	return q
}

// settled waits until no question of the pages is open.
func (p *actingPages) settled() {
	p.t.Helper()
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(time.Millisecond) {
		p.h.asks.mu.Lock()
		n := len(p.h.asks.asks)
		p.h.asks.mu.Unlock()
		if n == 0 {
			return
		}
		if time.Now().After(deadline) {
			p.t.Fatal("a question stayed open")
		}
	}
}

func artifactRef(p page.Access) *v1.PageRef { return htmlRef(p.Path, p.ArtifactID, p.DocumentID) }

// An HTML page's act asks what its command asks, and the window's answer runs it: the call that
// was asked about, once, while the page is trusted and the same.
func TestAPageActs(t *testing.T) {
	e := newPageEnv(t)
	const html = "<!-- cf:artifact v1 -->activity"
	art := e.artifact(t, "activity.html", html)
	var runs atomic.Int32
	var subject sync.Mutex
	number := "7"
	reg := command.NewRegistry()
	if err := reg.RegisterAll(command.Command{
		Name: "thread.rename", Title: "Rename", Category: "Test",
		Args: []command.ArgSpec{{Name: "thread", Type: command.String, Context: command.ContextThread}, {Name: "name", Type: command.String, Required: true}},
		Run: func(_ context.Context, c command.Context, a command.Args) (command.Result, error) {
			runs.Add(1)
			if c.Origin != command.OriginPage || c.ActiveThreadID != "s-1" || a.String("name") != "Example" {
				t.Errorf("wrong target %+v", c)
			}
			return command.Result{Message: "Renamed", JSON: &v1.Thread{Id: "s-1", Name: "private"}}, nil
		},
	}, command.Command{
		// What it asks names what it would revert now, which can change before the yes.
		Name: "pr.revert", Title: "Revert", Category: "Test", Confirm: "Revert #{number}?", BindConfirm: "digest",
		DynamicConfirm: func(context.Context, command.Context, command.Args) (string, string) {
			subject.Lock()
			defer subject.Unlock()
			return "Revert #" + number + "?", ""
		},
		AskedAgain: func(a command.Args) bool {
			subject.Lock()
			defer subject.Unlock()
			return a.String("digest") != command.ConfirmDigest("Revert #"+number+"?")
		},
		Args: []command.ArgSpec{{Name: "repo", Type: command.String}, {Name: "number", Type: command.Int}, {Name: "digest", Type: command.String, Internal: command.ForQuestion}},
		Run: func(_ context.Context, c command.Context, a command.Args) (command.Result, error) {
			runs.Add(1)
			if c.Origin != command.OriginPage || a.String("repo") != "org/repo" || a.Int("number") != 7 {
				t.Errorf("wrong confirmed call %+v %+v", c, a)
			}
			return command.Result{Message: "Reverted", JSON: map[string]any{"number": 8, "private": "private"}}, nil
		},
	}); err != nil {
		t.Fatal(err)
	}
	p := newActingPages(t, e, reg, nil)
	ref := artifactRef(art)
	const target = `{"repo":"Org/Repo","number":7}`
	refused := func(res *v1.InvokeCommandResponse, err error, code connect.Code, words string) {
		t.Helper()
		if connect.CodeOf(err) != code || !strings.Contains(err.Error(), words) || strings.Contains(err.Error(), "private") {
			t.Fatalf("got %v %v, want %v (%s)", res, err, code, words)
		}
	}

	// What no page has, and arguments that the action does not take, are refused before anything
	// is asked or run.
	res, err := p.act(ref, "page.trust", "{}", "", false)
	refused(res, err, connect.CodeInvalidArgument, "no action that a page has")
	res, err = p.act(ref, "file.discard", `{}`, "", false) // a plugin's page's alone
	refused(res, err, connect.CodeInvalidArgument, "no action that a page has")
	res, err = p.act(ref, "plugin.open", `{"view":"main"}`, "", false) // an HTML page names the plugin
	refused(res, err, connect.CodeInvalidArgument, "plugin is required")
	res, err = p.act(ref, "pr.revert", `{"repo":"org/repo","number":7,"digest":"forged"}`, "", false)
	refused(res, err, connect.CodeInvalidArgument, "")
	res, err = p.act(ref, "pr.revert", `{"repo":"org/repo","number":"seven"}`, "", false)
	refused(res, err, connect.CodeInvalidArgument, "")
	e.trust(t, art.Path, false)
	res, err = p.act(ref, "thread.rename", `{"thread":"s-1","name":"Example"}`, "", false)
	refused(res, err, connect.CodePermissionDenied, "")
	art = e.trust(t, art.Path, true)
	ref = artifactRef(art)
	if runs.Load() != 0 {
		t.Fatal("ran what was refused")
	}

	// An action without a question runs at once, and says what it did.
	res, err = p.act(ref, "thread.rename", `{"thread":"s-1","name":"Example"}`, "", false)
	if err != nil || res.GetAsked() != nil || res.GetMessage() != "Renamed" || runs.Load() != 1 {
		t.Fatalf("rename: %v %v", res, err)
	}

	// One with a question waits for the user, and runs on their yes, once.
	q := p.asked(p.act(ref, "pr.revert", target, "", false))
	if q.GetCaller() != `Page "activity.html"` || q.GetMessage() != "Revert #7?" || runs.Load() != 1 {
		t.Fatalf("question %v, ran %d", q, runs.Load())
	}
	res, err = p.act(ref, "pr.revert", target, "", false)
	refused(res, err, connect.CodeFailedPrecondition, "already in progress")
	other := e.artifact(t, "other.html", html)
	res, err = p.answer(artifactRef(other), q.GetId(), true)
	refused(res, err, connect.CodeNotFound, "no question open")
	res, err = p.answer(ref, "pq-none", true)
	refused(res, err, connect.CodeNotFound, "no question open")
	res, err = p.answer(ref, q.GetId(), true)
	if err != nil || res.GetResultJson() != `{"number":8}` || res.GetMessage() != "Reverted" || res.GetAsked() != nil || runs.Load() != 2 {
		t.Fatalf("yes: %v %v, ran %d", res, err, runs.Load())
	}
	res, err = p.answer(ref, q.GetId(), true)
	refused(res, err, connect.CodeNotFound, "no question open")

	// A no runs nothing, and holds the page's next question back.
	q = p.asked(p.act(ref, "pr.revert", target, "", false))
	if res, err := p.answer(ref, q.GetId(), false); err != nil || res.GetAsked() != nil || res.GetResultJson() != "" {
		t.Fatalf("no: %v %v", res, err)
	}
	res, err = p.act(ref, "pr.revert", target, "", false)
	refused(res, err, connect.CodeFailedPrecondition, "ask again in 5 s")
	p.clock.move(pageAskGap)

	// A yes that came after what it was asked about changed runs nothing: the user is asked
	// about what is there now, and that question waits for no gap.
	q = p.asked(p.act(ref, "pr.revert", target, "", false))
	subject.Lock()
	number = "8"
	subject.Unlock()
	again := p.asked(p.answer(ref, q.GetId(), true))
	if again.GetId() == q.GetId() || again.GetMessage() != "Revert #8?" || runs.Load() != 2 {
		t.Fatalf("asked again %v, ran %d", again, runs.Load())
	}
	if res, err := p.answer(ref, again.GetId(), true); err != nil || res.GetResultJson() != `{"number":8}` || runs.Load() != 3 {
		t.Fatalf("yes to the new question: %v %v, ran %d", res, err, runs.Load())
	}
	subject.Lock()
	number = "7"
	subject.Unlock()

	// The end of the page's trust ends its question, as a no.
	q = p.asked(p.act(ref, "pr.revert", target, "", false))
	old := ref
	art = e.trust(t, art.Path, false)
	p.settled()
	art = e.trust(t, art.Path, true)
	ref = artifactRef(art)
	res, err = p.answer(old, q.GetId(), true)
	refused(res, err, connect.CodeNotFound, "no question open")
	res, err = p.act(ref, "pr.revert", target, "", false)
	refused(res, err, connect.CodeFailedPrecondition, "ask again in 5 s")
	p.clock.move(pageAskGap)

	// An edit of a self-contained page takes it from the yes.
	q = p.asked(p.act(ref, "pr.revert", target, "", false))
	if err := os.WriteFile(art.Path, []byte(html+"!"), 0o600); err != nil {
		t.Fatal(err)
	}
	res, err = p.answer(ref, q.GetId(), true)
	refused(res, err, connect.CodePermissionDenied, "")
	if runs.Load() != 3 {
		t.Fatal("ran for a page that changed")
	}
}

// What the window says of a page's act, beside the page: an act takes its arguments as JSON and of
// a context only its thread, and an answer nothing but itself.
func TestAPageActTakesNothingElse(t *testing.T) {
	e := newPageEnv(t)
	art := e.artifact(t, "activity.html", "<!-- cf:artifact v1 -->activity")
	p := newActingPages(t, e, command.NewRegistry(), nil)
	ref := artifactRef(art)
	for name, req := range map[string]*v1.InvokeCommandRequest{
		"args":                {Name: "pr.open", Page: ref, Gesture: true, Args: map[string]string{"repo": "org/repo"}},
		"select":              {Name: "pr.open", Page: ref, Gesture: true, Select: []string{"existing"}},
		"confirmed":           {Name: "pr.open", Page: ref, Gesture: true, Confirmed: true},
		"a context":           {Name: "pr.open", Page: ref, Gesture: true, Context: &v1.UiContext{ActiveThreadId: "t-1", ActiveProjectId: "web"}},
		"a plugin's thread":   {Name: "pr.open", Page: pluginRef("board", "b", 1), Gesture: true, Context: &v1.UiContext{ActiveThreadId: "t-1"}},
		"an answer's name":    {Name: "pr.open", Page: ref, Answer: &v1.PageAnswer{RequestId: "pq-1", Allow: true}},
		"an answer's gesture": {Page: ref, Gesture: true, Answer: &v1.PageAnswer{RequestId: "pq-1", Allow: true}},
		"an answer's yes":     {Page: ref, Yes: true, Answer: &v1.PageAnswer{RequestId: "pq-1", Allow: true}},
		"a gesture alone":     {Name: "pr.open", Gesture: true},
		"an answer alone":     {Answer: &v1.PageAnswer{RequestId: "pq-1", Allow: true}},
		"a read's settle":     {Name: "pr.list", Page: ref, Settle: "page"},
		"a settle alone":      {Name: "pr.open", Settle: "page"},
		// over_page_dialog is the window's word on a page's question, as it sends it.
		"over another act":    {Name: "pr.open", Page: ref, Gesture: true, Window: "w1", OverPageDialog: true},
		"over with no window": {Name: "dialog.show", Page: ref, Gesture: true, OverPageDialog: true},
		"over a read":         {Name: "dialog.show", Page: ref, OverPageDialog: true},
		"over an answer":      {Page: ref, OverPageDialog: true, Answer: &v1.PageAnswer{RequestId: "pq-1", Allow: true}},
		"over alone":          {Name: "dialog.show", OverPageDialog: true},
	} {
		if _, err := p.client.Invoke(t.Context(), connect.NewRequest(req)); connect.CodeOf(err) != connect.CodeInvalidArgument {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// A page's yes up front answers its command's own question, as command.Yes does: never what the
// command asks of a sandboxed thread's call (Command.Asks), nor the user's consent to run
// somebody's code.
func TestAPageActWithYes(t *testing.T) {
	e := newPageEnv(t)
	art := e.artifact(t, "activity.html", "<!-- cf:artifact v1 -->activity")
	var ran atomic.Int32
	run := func(context.Context, command.Context, command.Args) (command.Result, error) {
		ran.Add(1)
		return command.Result{}, nil
	}
	thread := []command.ArgSpec{{Name: "thread", Type: command.String}}
	reg := command.NewRegistry()
	if err := reg.RegisterAll(revertCommand(&ran),
		command.Command{Name: "thread.pin", Title: "Pin", Category: "Test", Args: thread, Run: run,
			Asks: func(context.Context, command.Context, command.Args) (*request.Ask, error) {
				return &request.Ask{Title: "Pin it?", Allow: "Pin", Call: &request.Call{Command: "thread.pin"}}, nil
			}},
		command.Command{Name: "thread.archive", Title: "Archive", Category: "Test", Args: thread, Run: run,
			Confirm: "Run their code?", Consent: true},
	); err != nil {
		t.Fatal(err)
	}
	p := newActingPages(t, e, reg, nil)
	ref := artifactRef(art)
	for _, tt := range []struct {
		name, args string
		runs       bool
	}{
		{"pr.revert", `{"repo":"org/repo","number":7}`, true},
		{"thread.pin", `{"thread":"s-1"}`, false},
		{"thread.archive", `{"thread":"s-1"}`, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			ran.Store(0)
			res, err := p.act(ref, tt.name, tt.args, "", true)
			if err != nil || (res.GetAsked() == nil) != tt.runs || (ran.Load() == 1) != tt.runs {
				t.Fatalf("%v %v, ran %d, want it to run at once = %v", res, err, ran.Load(), tt.runs)
			}
			if q := res.GetAsked(); q != nil {
				if _, err := p.answer(ref, q.GetId(), true); err != nil || ran.Load() != 1 {
					t.Fatalf("the user's yes: %v, ran %d", err, ran.Load())
				}
			}
		})
	}
}

// userQueue is how sandboxed each thread is, for a command's Asks: a thread that is not in it is.
type sandboxes map[string]bool

func (s sandboxes) Sandboxed(thread string) bool { return !s[thread] }
func (sandboxes) Ask(context.Context, request.Ask) (request.Request, error) {
	return request.Request{}, errors.New("a page is asked in the window")
}
func (sandboxes) ReadAsk(context.Context, string, string) (*request.Ask, error) { return nil, nil }

// A page acts for the thread that the window names while that thread is one of its owners and
// live, judged as that thread is; for any other, it acts for none, judged as a sandboxed one.
func TestAPageActsForALiveOwner(t *testing.T) {
	e := newPageEnv(t)
	art := e.artifact(t, "activity.html", "<!-- cf:artifact v1 -->activity")
	// t-1 owns it; s-2 does not.
	if err := e.store.Record(t.Context(), "t-1", art.Path, page.Shown); err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	live := map[string]bool{"t-1": true, "s-2": true}
	var got atomic.Value
	reg := command.NewRegistry()
	if err := reg.Register(command.Command{Name: "thread.pin", Title: "Pin", Category: "Test",
		Args: []command.ArgSpec{{Name: "thread", Type: command.String}},
		Asks: func(context.Context, command.Context, command.Args) (*request.Ask, error) {
			return &request.Ask{Title: "Pin it?", Allow: "Pin", Call: &request.Call{Command: "thread.pin"}}, nil
		},
		Run: func(_ context.Context, c command.Context, _ command.Args) (command.Result, error) {
			got.Store(c.ActiveThreadID)
			return command.Result{}, nil
		}}); err != nil {
		t.Fatal(err)
	}
	p := newActingPages(t, e, reg, func(_ context.Context, id string) bool {
		mu.Lock()
		defer mu.Unlock()
		return live[id]
	})
	ref := artifactRef(art)
	for _, tt := range []struct {
		name, thread string
		unsandboxed  []string
		archived     bool
		asks         bool
		actsFor      string
	}{
		{"a live owner, not sandboxed", "t-1", []string{"t-1"}, false, false, "t-1"},
		{"a live owner, sandboxed", "t-1", nil, false, true, "t-1"},
		{"an archived owner", "t-1", []string{"t-1"}, true, true, ""},
		{"a thread that is no owner", "s-2", []string{"t-1", "s-2"}, false, true, ""},
		{"no thread", "", []string{"t-1"}, false, true, ""},
	} {
		t.Run(tt.name, func(t *testing.T) {
			s := sandboxes{}
			for _, id := range tt.unsandboxed {
				s[id] = true
			}
			reg.SetUserQueue(s)
			mu.Lock()
			live["t-1"] = !tt.archived
			mu.Unlock()
			got.Store("unset")
			p.clock.move(time.Minute) // no question of the row before holds this one back
			res, err := p.act(ref, "thread.pin", `{"thread":"s-9"}`, tt.thread, false)
			if err != nil || (res.GetAsked() != nil) != tt.asks {
				t.Fatalf("%v %v, want a question = %v", res, err, tt.asks)
			}
			if q := res.GetAsked(); q != nil {
				if _, err := p.answer(ref, q.GetId(), true); err != nil {
					t.Fatal(err)
				}
			}
			if got.Load() != tt.actsFor {
				t.Fatalf("acted for %q, want %q", got.Load(), tt.actsFor)
			}
		})
	}

	// The thread is looked at again when the user answers: a yes given while it was a live owner
	// does not cover the call once it is archived, which is asked as one for no thread.
	reg.SetUserQueue(sandboxes{})
	mu.Lock()
	live["t-1"] = true
	mu.Unlock()
	p.clock.move(time.Minute)
	q := p.asked(p.act(ref, "thread.pin", `{"thread":"s-9"}`, "t-1", false))
	mu.Lock()
	live["t-1"] = false
	mu.Unlock()
	got.Store("unset")
	again := p.asked(p.answer(ref, q.GetId(), true))
	if got.Load() != "unset" {
		t.Fatal("ran on a yes for another thread")
	}
	if _, err := p.answer(ref, again.GetId(), true); err != nil || got.Load() != "" {
		t.Fatalf("the new yes: %v, acted for %q", err, got.Load())
	}
}

// The time the user takes to answer is theirs: the call that they allow has all of its own time.
func TestAPageQuestionTakesNoTimeOfTheCall(t *testing.T) {
	e := newPageEnv(t)
	art := e.artifact(t, "activity.html", "<!-- cf:artifact v1 -->activity")
	var ran atomic.Int32
	reg := command.NewRegistry()
	if err := reg.Register(revertCommand(&ran)); err != nil {
		t.Fatal(err)
	}
	h := NewPage(e.store, e.root, nil).WithArtifactActions(actionsTaking(t, reg, 100*time.Millisecond), nil)
	srv := httptest.NewServer(asWindow(NewCommand(command.NewRegistry()).WithPageReads(h).Route().Handler))
	t.Cleanup(srv.Close)
	p := &actingPages{t: t, h: h, client: codefoundryv1connect.NewCommandServiceClient(srv.Client(), srv.URL), clock: &fakeClock{}}
	ref := artifactRef(art)
	res, err := p.act(ref, "pr.revert", `{"repo":"org/repo","number":7}`, "", false)
	if err != nil || res.GetAsked() == nil {
		t.Fatalf("%v %v", res, err)
	}
	time.Sleep(300 * time.Millisecond) // the user reads the question for longer than the call may take
	if res, err := p.answer(ref, res.GetAsked().GetId(), true); err != nil || ran.Load() != 1 {
		t.Fatalf("%v %v, ran %d", res, err, ran.Load())
	}
}

// A plugin's page acts in its mount: its question's yes waits there, and ends with the page.
// The tabs of one view share their questions' count.
func TestAPluginPageActs(t *testing.T) {
	h, surfaces, _ := newSurfaceServer(t)
	pages := NewPage(nil, "", nil).WithPlugins(h)
	asks, clock := testAsks()
	pages.asks = asks
	srv := httptest.NewServer(asWindow(NewCommand(command.NewRegistry()).WithPageReads(pages).Route().Handler))
	t.Cleanup(srv.Close)
	p := &actingPages{t: t, h: pages, client: codefoundryv1connect.NewCommandServiceClient(srv.Client(), srv.URL), clock: clock}
	mounts := map[string]context.CancelFunc{}
	var mu sync.Mutex
	surfaces.Mount = func(c plugin.FrontendCall) (context.Context, error) {
		mu.Lock()
		defer mu.Unlock()
		ctx, unmount := context.WithCancel(t.Context())
		mounts[c.Instance] = unmount
		return ctx, nil
	}
	var calls []plugin.FrontendCall
	surfaces.Call = func(_ context.Context, c plugin.FrontendCall) (plugin.FrontendResult, error) {
		mu.Lock()
		defer mu.Unlock()
		calls = append(calls, c)
		switch {
		case c.ConfirmationID != "" && c.Approved:
			return plugin.FrontendResult{CommandResult: pluginResult("Merged", `{"merged":true}`)}, nil
		case c.ConfirmationID != "":
			return plugin.FrontendResult{CommandResult: pluginResult("Action declined", "")}, nil
		}
		return plugin.FrontendResult{Asked: true, Confirmation: &plugin.FrontendConfirmation{ID: "slot-" + c.Instance, Caller: "Board", Question: plugin.Question{Title: "Merge?", Message: "Merge #7?"}}}, nil
	}
	last := func() plugin.FrontendCall {
		mu.Lock()
		defer mu.Unlock()
		return calls[len(calls)-1]
	}
	one, two := pluginRef("one", "b", 3), pluginRef("two", "b", 3)
	one.GetPlugin().TabId = "t-1"

	q := p.asked(p.act(one, "pr.merge", `{"number":7}`, "", true))
	if c := last(); !c.Interactive || !c.Yes || !c.Reask || !c.Window || c.Tab != "t-1" || c.Command != "pr.merge" || c.ArgsJSON != `{"number":7}` || c.Version != 3 {
		t.Fatalf("the act reached the store as %+v", c)
	}
	if q.GetCaller() != "Board" || q.GetTitle() != "Merge?" {
		t.Fatalf("question %v", q)
	}
	// Each mount has one question open: another mount of the view asks on its own.
	q2 := p.asked(p.act(two, "pr.merge", `{"number":7}`, "", false))
	_, err := p.act(one, "pr.merge", `{"number":7}`, "", false)
	if connect.CodeOf(err) != connect.CodeFailedPrecondition || !strings.Contains(err.Error(), "already has a question open") {
		t.Fatalf("the same mount while it asks: %v", err)
	}
	if c := last(); c.Instance != "one" || c.ConfirmationID != "slot-one" || c.Approved {
		t.Fatalf("the refused question was not let go: %+v", c)
	}
	if _, err := p.answer(two, q.GetId(), true); connect.CodeOf(err) != connect.CodeNotFound {
		t.Fatalf("another mount's answer: %v", err)
	}
	if _, err := p.answer(two, q2.GetId(), false); err != nil {
		t.Fatal(err)
	}
	res, err := p.answer(one, q.GetId(), true)
	if c := last(); err != nil || res.GetResultJson() != `{"merged":true}` || res.GetMessage() != "Merged" || c.ConfirmationID != "slot-one" || !c.Approved || !c.Window || c.Tab != "t-1" {
		t.Fatalf("yes: %v %v, the store got %+v", res, err, c)
	}

	// The page's end ends its question as a no, which the mount is told. The question opens right
	// after the mount's no: a plugin's page asks only after a press that a no ends, and no no holds
	// its next question back.
	q = p.asked(p.act(two, "pr.merge", `{"number":7}`, "", false))
	mu.Lock()
	mounts["two"]()
	mu.Unlock()
	p.settled()
	// The question ends before its command hears the no (pageAsks.withdraw).
	eventually(t, "the mount told of the no", func() bool { c := last(); return c.ConfirmationID == "slot-two" && !c.Approved })
	if _, err := p.answer(two, q.GetId(), true); connect.CodeOf(err) != connect.CodeNotFound {
		t.Fatalf("a yes after the page went: %v", err)
	}
}

func pluginResult(message, data string) pluginsdk.CommandResult {
	return pluginsdk.CommandResult{Message: message, JSON: json.RawMessage(data)}
}
