package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/capability"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/presence"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/thread/threadtest"
)

// asIf serves r as the daemon's auth does for a request of by.
func asIf(t *testing.T, by capability.Caller, r Route) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
		r.Handler.ServeHTTP(w, q.WithContext(capability.WithCaller(q.Context(), by)))
	}))
	t.Cleanup(srv.Close)
	return srv
}

// Whatever a call with an agent's credential says of itself, a command finds that agent and
// nobody else: not the user, the window, a page, a plugin or another thread. What the call says
// it is about stays.
func TestAnAgentCannotSayWhoItIs(t *testing.T) {
	const cli, page, plug = v1.CallOrigin_CALL_ORIGIN_CLI, v1.CallOrigin_CALL_ORIGIN_PAGE, v1.CallOrigin_CALL_ORIGIN_PLUGIN
	claims := map[string]*v1.UiContext{
		"nothing":               nil,
		"its thread":            {Origin: cli, ActiveThreadId: "s-1"},
		"no thread":             {Origin: cli},
		"another thread":        {Origin: cli, ActiveThreadId: "s-ember"},
		"a CLI with a view":     {Origin: cli, ActiveView: "settings"},
		"the window":            {ActiveView: "settings", ActiveThreadId: "s-ember"},
		"a page":                {Origin: page, PagePath: "/p.html", ActiveThreadId: "s-ember"},
		"a page without a file": {Origin: page},
		"a plugin":              {Origin: plug, ActiveThreadId: "s-ember", ActiveView: "thread"},
	}
	for _, own := range []string{"s-1", ""} {
		for name, claim := range claims {
			t.Run(own+" says "+name, func(t *testing.T) {
				var when, ran command.Context
				reg := command.NewRegistry()
				if err := reg.Register(command.Command{Name: "test.who", Title: "Who", Category: "Test", JSON: command.NoJSON, NoPalette: true, NoKeybinding: true,
					When: func(c command.Context) bool { when = c; return true },
					Run: func(_ context.Context, c command.Context, _ command.Args) (command.Result, error) {
						ran = c
						return command.Result{}, nil
					}}); err != nil {
					t.Fatal(err)
				}
				srv := asIf(t, capability.Caller{Agent: true, Thread: own}, NewCommand(reg).Route())
				c := codefoundryv1connect.NewCommandServiceClient(srv.Client(), srv.URL)
				if _, err := c.Invoke(t.Context(), connect.NewRequest(&v1.InvokeCommandRequest{Name: "test.who", Context: claim})); err != nil {
					t.Fatal(err)
				}
				for at, got := range map[string]command.Context{"When": when, "Run": ran} {
					if got.FromUser() || got.ByUser() || got.FromWindow() || got.Unnamed() || got.SenderThread() != own {
						t.Errorf("%s takes it for somebody else: %+v", at, got)
					}
				}
				if ran.CallerThreadID != own || ran.AskingThread() != own {
					t.Errorf("Run has thread %q, %q; want %q", ran.CallerThreadID, ran.AskingThread(), own)
				}
				if ran.ActiveThreadID != claim.GetActiveThreadId() {
					t.Errorf("about thread %q, want %q", ran.ActiveThreadID, claim.GetActiveThreadId())
				}
			})
		}
	}
}

// A request that names the thread that asks is answered as that of an agent's token, for each
// handler that takes one; without a token it is the one named.
func TestTheAskerIsTheTokens(t *testing.T) {
	until := timestamppb.New(time.Now().Add(time.Hour))
	type client = codefoundryv1connect.ThreadServiceClient
	for name, tt := range map[string]struct {
		do func(ctx context.Context, c client, by string) error
		// The store's record of the call when the thread asks it of itself, and otherwise.
		self, other string
	}{
		"archive": {func(ctx context.Context, c client, by string) error {
			_, err := c.Archive(ctx, connect.NewRequest(&v1.ArchiveThreadRequest{Id: "s-1", Archived: true, ByThreadId: by}))
			return err
		}, "PutAwaySelf s-1 archive", "Archive s-1 true"},
		"snooze": {func(ctx context.Context, c client, by string) error {
			_, err := c.Snooze(ctx, connect.NewRequest(&v1.SnoozeThreadRequest{Id: "s-1", Save: true, ByThreadId: by}))
			return err
		}, "PutAwaySelf s-1 save", "SaveForLater s-1"},
		"snooze until": {func(ctx context.Context, c client, by string) error {
			_, err := c.Snooze(ctx, connect.NewRequest(&v1.SnoozeThreadRequest{Id: "s-1", Until: until, ByThreadId: by}))
			return err
		}, "PutAwaySelf s-1 snooze", "Snooze s-1 "},
	} {
		t.Run(name, func(t *testing.T) {
			for _, c := range []struct {
				by    capability.Caller
				named string
				want  string
			}{
				{capability.Caller{Agent: true, Thread: "s-1"}, "", tt.self},
				{capability.Caller{Agent: true, Thread: "s-1"}, "s-2", tt.self},
				{capability.Caller{Agent: true, Thread: "s-2"}, "s-1", tt.other},
				{capability.Caller{Agent: true}, "s-1", tt.other},
				{capability.Caller{Window: true}, "s-1", tt.self},
				{capability.Caller{}, "", tt.other},
			} {
				b := bus.New()
				fake := threadtest.New(b)
				fake.Put(thread.Thread{ID: "s-1"})
				srv := asIf(t, c.by, NewThread(fake, b).Route())
				if err := tt.do(t.Context(), codefoundryv1connect.NewThreadServiceClient(srv.Client(), srv.URL), c.named); err != nil {
					t.Fatal(err)
				}
				if calls := fake.Calls(); len(calls) == 0 || !strings.HasPrefix(calls[0], c.want) {
					t.Errorf("%+v names %q: %v, want %q", c.by, c.named, calls, c.want)
				}
			}
		})
	}
	t.Run("send", func(t *testing.T) {
		b := bus.New()
		fake := threadtest.New(b)
		fake.Put(thread.Thread{ID: "s-1"})
		srv := asIf(t, capability.Caller{Agent: true, Thread: "s-2"}, NewThread(fake, b).Route())
		res, err := codefoundryv1connect.NewThreadServiceClient(srv.Client(), srv.URL).Send(t.Context(),
			connect.NewRequest(&v1.SendThreadMessageRequest{ThreadId: "s-1", Text: "hi", ByThreadId: "s-ember", Reply: v1.ReplyMark_REPLY_MARK_NONE}))
		if err != nil {
			t.Fatal(err)
		}
		if got := res.Msg.GetItem().GetUserMessage().GetSentByThreadId(); got != "s-2" {
			t.Errorf("sent by %q, want the token's s-2", got)
		}
	})
}

// Who reads or watches the app's data is the token's thread; the one that the request names is
// only what the resource is about.
func TestDataAskerIsTheTokens(t *testing.T) {
	for _, tt := range []struct {
		by   capability.Caller
		want command.Asker
	}{
		{capability.Caller{Agent: true, Thread: "s-1"}, command.Asker{Agent: true, Thread: "s-1"}},
		{capability.Caller{Agent: true}, command.Asker{Agent: true}},
		{capability.Caller{}, command.Asker{Thread: "s-ember"}},
	} {
		f := &fakeData{values: []plugin.ResourceSnapshot{{Data: json.RawMessage(`1`)}}}
		h := NewData(f)
		srv := asIf(t, tt.by, h.Route())
		s, err := codefoundryv1connect.NewDataServiceClient(srv.Client(), srv.URL).Watch(t.Context(),
			connect.NewRequest(&v1.WatchDataRequest{Resource: "ember.memory.list", ThreadId: "s-ember"}))
		if err != nil {
			t.Fatal(err)
		}
		for s.Receive() {
		}
		if f.asked.By != tt.want || f.asked.Thread != "s-ember" {
			t.Errorf("a watch by %+v: %+v, want %+v about s-ember", tt.by, f.asked, tt.want)
		}

		f.asked = plugin.DataCall{}
		reg := command.NewRegistry()
		if err := command.RegisterData(reg, h); err != nil {
			t.Fatal(err)
		}
		srv = asIf(t, tt.by, NewCommand(reg).Route())
		if _, err := codefoundryv1connect.NewCommandServiceClient(srv.Client(), srv.URL).Invoke(t.Context(), connect.NewRequest(&v1.InvokeCommandRequest{
			Name: "data.read", Args: map[string]string{"resource": "ember.memory.list"}, Context: &v1.UiContext{Origin: v1.CallOrigin_CALL_ORIGIN_CLI, ActiveThreadId: "s-ember"},
		})); err != nil {
			t.Fatal(err)
		}
		if f.asked.By != tt.want || f.asked.Thread != "s-ember" {
			t.Errorf("a read by %+v: %+v, want %+v about s-ember", tt.by, f.asked, tt.want)
		}
	}
}

// An agent's event stream that says it is a window's does not count as one.
func TestAnAgentsStreamIsNoWindow(t *testing.T) {
	for by, want := range map[capability.Caller]int{{Window: true}: 1, {}: 1, {Agent: true, Thread: "s-1"}: 0, {Agent: true}: 0} {
		clients := NewClients(presence.New())
		h := NewEvents(EventsDeps{Bus: bus.New(), Clients: clients})
		leave := h.joinClient(capability.WithCaller(t.Context(), by), &v1.WatchEventsRequest{ClientKind: v1.ClientKind_CLIENT_KIND_GUI, ClientId: "a", Visible: true, Focused: true})
		if got := clients.Windows(); got != want {
			t.Errorf("%+v makes %d windows, want %d", by, got, want)
		}
		leave()
	}
}
