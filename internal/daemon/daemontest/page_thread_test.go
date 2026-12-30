package daemontest

import (
	"encoding/json"
	"slices"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// A page's action runs in the thread that the window says the page is of, while that thread owns
// the page and is live, and is asked what that thread would be: putting another thread in auto
// asks the page of a supervised thread first. A thread the daemon does not know, one that does
// not own the page, or an archived owner is no thread, and a page of no thread is held to a new
// thread's mode (auto), which asks nothing.
func TestAPageActsInItsThread(t *testing.T) {
	d := Start(t, nil)
	claude("text-table.jsonl", "text-table.jsonl")(t, &world{Daemon: d})
	p := openPage(t, d)
	newThread := func(name string) string {
		var made struct {
			Thread struct {
				ID string `json:"id"`
			} `json:"thread"`
		}
		res, err := p.act(t, "thread.new", map[string]any{"noProject": true, "prompt": "Hello", "name": name, "permission": "supervised", "focus": false})
		if err == nil {
			err = json.Unmarshal([]byte(res), &made)
		}
		if err != nil || made.Thread.ID == "" {
			t.Fatalf("thread.new: %s, %v", res, err)
		}
		return made.Thread.ID
	}
	own, other := newThread("Own"), newThread("Other")
	d.command(t, true, "page.open", map[string]any{"path": p.doc.Path, "thread": own, "focus": false})
	loosen := map[string]any{"thread": other, "permission": "auto"}

	if !p.asks(t, own, "thread.edit", loosen) {
		t.Error("the page of a supervised thread puts another in auto unasked")
	}
	for _, tt := range []struct{ name, thread string }{
		{"a thread that is not there", "t-nope"},
		{"a thread that does not own it", other},
		{"an archived thread", own},
	} {
		if tt.thread == own {
			d.command(t, true, "thread.archive", map[string]any{"thread": own})
		}
		d.command(t, true, "thread.edit", map[string]any{"thread": other, "permission": "supervised"})
		if p.asks(t, tt.thread, "thread.edit", loosen) {
			t.Errorf("the page of %s is asked, where a page of no thread is not", tt.name)
		}
	}
}

// asks reports whether the page's action, run in thread, waits for the user's yes, as the window
// acts for the page after a click, with the page's yes. One that asks is answered no.
func (p *page) asks(t *testing.T, thread, name string, args map[string]any) bool {
	t.Helper()
	b, err := json.Marshal(args)
	if err != nil {
		t.Fatal(err)
	}
	res, err := p.d.Command.Invoke(t.Context(), connect.NewRequest(&v1.InvokeCommandRequest{
		Name: name, Page: p.ref(), ArgsJson: string(b), Gesture: true, Yes: true, Context: &v1.UiContext{ActiveThreadId: thread}, Window: p.d.window(t)}))
	if err != nil {
		t.Fatalf("%s in %s: %v", name, thread, err)
	}
	q := res.Msg.GetAsked()
	if q != nil {
		if _, err := p.d.Command.Invoke(t.Context(), connect.NewRequest(&v1.InvokeCommandRequest{
			Page: p.ref(), Answer: &v1.PageAnswer{RequestId: q.GetId()}})); err != nil {
			t.Fatalf("the no to %s: %v", name, err)
		}
	}
	return q != nil
}

// What a page that starts a turn and shows how it went relies on, now that thread.wait is no
// call of a page's (the pages skill's recipe): by the time thread.new or thread.send resolves,
// the thread's watch shows that turn, busy or already over with a later statusChangedAt, so that
// the state from before is never taken for its end. The end is then a status other than busy.
func TestAPageFollowsTheTurnItStarted(t *testing.T) {
	d := Start(t, nil)
	claude("text-table.jsonl", "text-table.jsonl")(t, &world{Daemon: d})
	p := openPage(t, d)
	type row struct {
		ID, Status, StatusReason string
		StatusChangedAt          time.Time
	}
	shown := func(call, id string) (r row, ok bool) {
		var list struct{ Items []row }
		if err := json.Unmarshal([]byte(p.shows[call]), &list); err != nil {
			return row{}, false
		}
		i := slices.IndexFunc(list.Items, func(r row) bool { return r.ID == id })
		if i < 0 {
			return row{}, false
		}
		return list.Items[i], true
	}
	ended := func(call, id string) row {
		t.Helper()
		for {
			if r, ok := shown(call, id); ok && r.Status != "busy" {
				return r
			}
			if !p.take(t) {
				t.Fatalf("the turn never ended: %s", p.shows[call])
			}
		}
	}

	const all = "thread.list"
	p.watch(t, []string{all}, nil)
	p.settle(t)
	res, err := p.act(t, "thread.new", map[string]any{"noProject": true, "prompt": "Hello", "name": "Turns", "focus": false})
	var made struct{ Thread struct{ ID string } }
	if err == nil {
		err = json.Unmarshal([]byte(res), &made)
	}
	if err != nil || made.Thread.ID == "" {
		t.Fatalf("thread.new: %s, %v", res, err)
	}
	id := made.Thread.ID
	p.settleFor(t, "thread.new")
	if r, ok := shown(all, id); !ok || (r.Status != "busy" && r.StatusReason != "finished") {
		t.Fatalf("when thread.new resolved, the page showed %+v (listed %v), not its turn", r, ok)
	}
	// A turn that the user has not seen yet is attention, one they have idle: finished either way.
	if r := ended(all, id); r.StatusReason != "finished" {
		t.Fatalf("the first turn ended as %+v", r)
	}

	one := `thread.list {"thread":["` + id + `"]}`
	p.watch(t, []string{one}, []string{all})
	p.settle(t)
	before, _ := shown(one, id)
	if _, err := p.act(t, "thread.send", map[string]any{"thread": id, "text": "Once more"}); err != nil {
		t.Fatal(err)
	}
	p.settleFor(t, "thread.send")
	if r, _ := shown(one, id); r.Status != "busy" && !r.StatusChangedAt.After(before.StatusChangedAt) {
		t.Fatalf("when thread.send resolved, the page showed %+v, as before it: the end of the last turn would pass for this one's", r)
	}
	if r := ended(one, id); r.StatusReason != "finished" || !r.StatusChangedAt.After(before.StatusChangedAt) {
		t.Fatalf("the second turn ended as %+v", r)
	}
}
