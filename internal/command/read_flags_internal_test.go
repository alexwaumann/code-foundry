package command

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"testing"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// askedData answers every read with an empty list and keeps what it was asked.
type askedData struct{ asked []DataRequest }

func (d *askedData) ReadData(_ context.Context, q DataRequest) (json.RawMessage, error) {
	d.asked = append(d.asked, q)
	return json.RawMessage(`{"items":[]}`), nil
}

// listing is a thread.list that gives its read an argument of its own making, as the real one
// does with --created-by: --select and --watch have to read what its --json reads.
func listing(t *testing.T) (*Registry, *askedData) {
	t.Helper()
	r, d := NewRegistry(), &askedData{}
	r.SetData(d)
	err := r.Register(Command{
		Name: "thread.list", Title: "List Threads", Category: "Thread", Description: "The threads.", ReadOnly: true,
		JSON: reflect.TypeFor[pageapi.ThreadListResult](),
		Args: []ArgSpec{
			{Name: "status", Type: String, Description: "Only these"},
			notForPages(ArgSpec{Name: "mine", Type: Bool, Description: "Only the caller's children"}),
			notForPages(ArgSpec{Name: "short", Type: Bool, Description: "Print less"}),
		},
		Run: func(ctx context.Context, c Context, a Args) (Result, error) {
			more := map[string]any{}
			if a.Bool("mine") {
				more["createdBy"] = "s-lead"
			}
			list, err := readOnce[pageapi.ThreadListResult](ctx, r, c, "thread.list", a, more)
			return Result{Message: "threads", JSON: list}, err
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return r, d
}

func argNames(c Command) []string {
	var out []string
	for _, a := range c.Args {
		out = append(out, a.Name)
	}
	return out
}

func TestReadFlags(t *testing.T) {
	r, _ := listing(t)
	c, _ := r.Get("thread.list")
	if names := argNames(c); !slices.Contains(names, "select") || !slices.Contains(names, "watch") || !c.watches || !c.selects {
		t.Errorf("thread.list has %v, want --select and --watch", names)
	}
	for _, tc := range []struct {
		cmd            Command
		select_, watch bool
	}{
		// A read that cannot be watched.
		{Command{Name: "thread.search", ReadOnly: true, JSON: reflect.TypeFor[pageapi.ThreadSearchResult](),
			Args: []ArgSpec{{Name: "query", Type: String, Description: "q"}}}, true, false},
		// A --watch of its own stays its own.
		{Command{Name: "action.output", ReadOnly: true, Args: []ArgSpec{{Name: "watch", Type: Bool, Description: "Wait"}}}, true, false},
		// No read has the name.
		{Command{Name: "thread.rename"}, false, false},
	} {
		tc.cmd.Title, tc.cmd.Category, tc.cmd.Description = "T", "C", "D."
		tc.cmd.Run = func(context.Context, Context, Args) (Result, error) { return Result{}, nil }
		readFlags(&tc.cmd)
		if tc.cmd.selects != tc.select_ || tc.cmd.watches != tc.watch {
			t.Errorf("%s: select %v, watch %v; want %v, %v", tc.cmd.Name, tc.cmd.selects, tc.cmd.watches, tc.select_, tc.watch)
		}
	}
}

func TestSelectReadsWhatJSONReads(t *testing.T) {
	r, d := listing(t)
	res, err := r.Invoke(t.Context(), Context{}, "thread.list", map[string]string{"status": "idle", "mine": "true", "select": "items.id, items.name"})
	if err != nil {
		t.Fatal(err)
	}
	if len(d.asked) != 1 {
		t.Fatalf("read %d times: %+v", len(d.asked), d.asked)
	}
	q := d.asked[0]
	if q.ArgsJSON != `{"createdBy":"s-lead","status":"idle"}` || !slices.Equal(q.Select, []string{"items.id", "items.name"}) {
		t.Errorf("read %+v", q)
	}
	if string(res.JSON.(json.RawMessage)) != `{"items":[]}` || res.Message != "{\n  \"items\": []\n}" {
		t.Errorf("result %q, %v", res.Message, res.JSON)
	}
}

func TestWatchRequest(t *testing.T) {
	r, d := listing(t)
	thread := Context{Origin: OriginCLI, Agent: true, Thread: "s-1", ActiveThreadID: "s-1"}
	q, err := r.WatchRequest(t.Context(), thread, "thread.list", map[string]string{"watch": "true", "mine": "true", "select": "items.id"})
	if err != nil {
		t.Fatal(err)
	}
	if q.Resource != "thread.list" || q.ArgsJSON != `{"createdBy":"s-lead"}` || q.ThreadID != "s-1" || !slices.Equal(q.Select, []string{"items.id"}) {
		t.Errorf("watch %+v", q)
	}
	if len(d.asked) != 0 {
		t.Errorf("a watch's request read the data: %+v", d.asked)
	}
	if user, err := r.WatchRequest(t.Context(), Context{Origin: OriginCLI}, "thread.list", nil); err != nil || user.ThreadID != "" || user.By != (Asker{}) {
		t.Errorf("the user's watch %+v, %v", user, err)
	}

	for _, refused := range []struct {
		name string
		raw  map[string]string
	}{
		{"thread.list", map[string]string{"short": "true"}}, // what it prints, not what it reads
		{"thread.list", map[string]string{"status": "nope", "limit": "2"}},
		{"thread.lists", nil},
	} {
		if _, err := r.WatchRequest(t.Context(), thread, refused.name, refused.raw); err == nil {
			t.Errorf("%s %v: no error", refused.name, refused.raw)
		}
	}
	if _, err := r.Invoke(t.Context(), Context{}, "thread.list", map[string]string{"watch": "true"}); !errors.Is(err, ErrInvalidArgs) {
		t.Errorf("--watch through Invoke: %v", err)
	}
}

// A read's command, with --select or without, and its --watch read as the same caller, by which
// the read decides what it keeps from them (plugin.ThreadGuard, CallerGuard, ReaderGuard): a
// thread as its agent, a page and a plugin as outside, the user as nobody.
func TestReadAndWatchNameOneCaller(t *testing.T) {
	for _, tt := range []struct {
		name   string
		uctx   Context
		by     Asker
		thread string
	}{
		{"a thread", Context{Origin: OriginCLI, Agent: true, Thread: "s-1", ActiveThreadID: "s-1"}, Asker{Agent: true, Thread: "s-1"}, "s-1"},
		{"a thread about another", Context{Origin: OriginCLI, Agent: true, Thread: "s-1", ActiveThreadID: "s-2"}, Asker{Agent: true, Thread: "s-1"}, "s-2"},
		{"a page of a thread", Context{Origin: OriginPage, ActiveThreadID: "s-1"}, Asker{Thread: "s-1", Outside: true}, "s-1"},
		{"a plugin", Context{Origin: OriginPlugin, ActiveView: "thread", ActiveThreadID: "s-1"}, Asker{Thread: "s-1", Outside: true}, "s-1"},
		{"the window", Context{Window: true, ActiveView: "thread", ActiveThreadID: "s-1"}, Asker{}, ""},
		{"the user's terminal", Context{Origin: OriginCLI}, Asker{}, ""},
	} {
		r, d := listing(t)
		for _, raw := range []map[string]string{{"status": "idle"}, {"status": "idle", "select": "items.id"}} {
			if _, err := r.Invoke(t.Context(), tt.uctx, "thread.list", raw); err != nil {
				t.Fatalf("%s: %v", tt.name, err)
			}
		}
		w, err := r.WatchRequest(t.Context(), tt.uctx, "thread.list", map[string]string{"status": "idle"})
		if err != nil {
			t.Fatalf("%s: watch: %v", tt.name, err)
		}
		if len(d.asked) != 2 {
			t.Fatalf("%s: read %d times: %+v", tt.name, len(d.asked), d.asked)
		}
		for _, q := range append(d.asked, w) {
			if q.By != tt.by || q.ThreadID != tt.thread {
				t.Errorf("%s: read by %+v about %q, want %+v about %q", tt.name, q.By, q.ThreadID, tt.by, tt.thread)
			}
		}
	}
}
