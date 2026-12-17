package thread

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/publicvalue"
)

// writeAllow is the spawn environment of a thread whose Claude asks to Write on its first
// message (claudestream/testdata/write-allow.jsonl); the env's own capture answers every
// other thread with a turn that just ends.
var writeAllow = []string{fakeClaudeEnv + "=" + fixturePath("write-allow")}

// passedPerms are the passed-up permission items in items.
func passedPerms(items []Item) []Item {
	var out []Item
	for _, it := range items {
		if it.Kind == KindPermission && it.Request != nil && it.Request.PassedUp != nil {
			out = append(out, it)
		}
	}
	return out
}

// writer starts a worker of lead that asks to Write once it is sent "write", and returns
// it once it is idle, before it asks.
func (e *env) writer(name, lead string) Thread {
	e.t.Helper()
	return e.connected(CreateOptions{Name: name, CreatedBy: lead, Env: writeAllow})
}

// ask sends worker the message it asks to Write for and returns its pending request id.
func (e *env) ask(worker string) string {
	e.t.Helper()
	if _, err := e.m.Send(e.ctx(), worker, Message{Text: "write"}); err != nil {
		e.t.Fatal(err)
	}
	e.waitFor(worker, "its permission prompt", func(s Thread) bool { return strings.HasPrefix(s.StatusReason, "permission:") })
	return e.items(worker).Pending[0].RequestID
}

// leadInTurn starts a lead whose own Write prompt keeps it in a turn.
func (e *env) leadInTurn() Thread {
	e.t.Helper()
	l := e.create(CreateOptions{Name: "lead", InitialPrompt: "write", Env: writeAllow})
	return e.waitFor(l.ID, "the lead's own prompt", func(s Thread) bool { return strings.HasPrefix(s.StatusReason, "permission:") })
}

// passedUp waits for one passed-up permission item on lead.
func (e *env) passedUp(lead string) Item {
	e.t.Helper()
	return passedPerms(e.waitItems(lead, "a passed-up permission prompt", func(items []Item) bool { return len(passedPerms(items)) == 1 }))[0]
}

// noneFor checks that lead has no passed-up permission item for a while.
func (e *env) noneFor(lead string) {
	e.t.Helper()
	time.Sleep(150 * time.Millisecond)
	if n := len(passedPerms(e.items(lead).Items)); n != 0 {
		e.t.Fatalf("%d permission prompts passed up to %s", n, lead)
	}
}

func TestBackstopDue(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name string
		told int64
		l    leadNow
		up   bool
	}{
		{"told, the turn that took the wake ended", 5, leadNow{handled: 5, running: true}, true},
		{"told, a later turn ended", 5, leadNow{handled: 9, running: true}, true},
		{"told, queued mid-turn: the turn running ended without reading it", 5, leadNow{handled: 4, running: true}, false},
		{"told, still in the turn", 5, leadNow{handled: 4, running: true, inTurn: true}, false},
		{"told, its process ended before it read the wake", 5, leadNow{handled: 4}, true},
		{"told, starting", 5, leadNow{handled: 4, running: true, starting: true}, false},
		{"not told, a wake on its way", 0, leadNow{wakeOnWay: true}, false},
		{"not told, a wake on its way to a running lead", 0, leadNow{running: true, wakeOnWay: true}, false},
		{"not told, in a turn (thread wait)", 0, leadNow{running: true, inTurn: true}, false},
		{"not told, starting", 0, leadNow{running: true, starting: true}, false},
		{"not told, idle and no wake", 0, leadNow{running: true}, true},
		{"not told, stopped and no wake", 0, leadNow{}, true},
		{"not told, its Claude does not start", 0, leadNow{startFailed: true, wakeOnWay: true}, true},
		{"not told, failed before but running now", 0, leadNow{running: true, startFailed: true, inTurn: true}, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := backstopDue(tt.told, tt.l); (got != "") != tt.up {
				t.Errorf("backstopDue = %q, want up %v", got, tt.up)
			}
		})
	}
}

// A lead that will not be woken (no subscription, stopped) has its worker's prompt passed
// up at once, by the app: the same request on the lead, in Needs you, and no wake.
func TestPassUpPermissionNoWakeReachesTheLead(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	lead := e.stopped("lead")
	w := e.writer("Writer", lead.ID)
	req := e.ask(w.ID)
	it := e.passedUp(lead.ID)
	wi, _ := lastKind(e.items(w.ID).Items, KindPermission)
	p := it.Request.PassedUp
	if !p.Auto || p.Kind != PassUpPermission || p.From != w.ID || p.WorkerRequest != req || p.FromName != "Writer" {
		t.Errorf("passed up = %+v", p)
	}
	if it.Request.ToolName != "Write" || it.Request.InputJSON != wi.Request.InputJSON || it.Request.State != RequestPending || it.Request.ToolUseID != "" {
		t.Errorf("item = %+v", it.Request)
	}
	l := e.waitFor(lead.ID, "the overlay", func(s Thread) bool { return s.PassedUp == 1 })
	if l.Status != StatusNeedsAttention || !strings.HasPrefix(l.StatusReason, "permission: From Writer: Write") {
		t.Errorf("lead shows %v %q", l.Status, l.StatusReason)
	}
	if pend := e.items(lead.ID).Pending; len(pend) != 1 || pend[0].From != w.ID || pend[0].Kind != KindPermission {
		t.Errorf("pending = %+v", pend)
	}
	if n := len(wakes(e.items(lead.ID).Items)); n != 0 {
		t.Errorf("%d wakes to the lead", n)
	}
	if _, err := e.m.PassUp(e.ctx(), lead.ID, w.ID, req); !errors.Is(err, ErrFailedPrecondition) || !strings.Contains(err.Error(), "already passed up") {
		t.Errorf("the lead after the app: %v", err)
	}
}

// The lead is woken with the prompt and the pass-up line; the turn that wake started ends
// without an answer, and the app passes the prompt up.
func TestPassUpPermissionAfterTheToldTurnEnds(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	lead := e.stopped("lead")
	w := e.writer("Writer", lead.ID)
	if _, err := e.m.Subscribe(e.ctx(), SubscribeOptions{SubscriberID: lead.ID, TargetThreadID: w.ID, Condition: CondAttention, Repeat: true}); err != nil {
		t.Fatal(err)
	}
	req := e.ask(w.ID)
	it := e.passedUp(lead.ID)
	if !it.Request.PassedUp.Auto || it.Request.PassedUp.WorkerRequest != req {
		t.Errorf("passed up = %+v", it.Request.PassedUp)
	}
	items := e.items(lead.ID).Items
	wk := wakes(items)
	if len(wk) != 1 || !strings.Contains(wk[0].Text, PassUpPermissionLine(w.ID, req)) {
		t.Fatalf("wakes %+v", wk)
	}
	// Passed up after the turn the wake started ended.
	end, _ := lastKind(items, KindTurnEnd)
	if end.Ordinal == 0 || end.Ordinal < wk[0].Ordinal || it.Ordinal < end.Ordinal {
		t.Errorf("wake %d, turn end %d, item %d", wk[0].Ordinal, end.Ordinal, it.Ordinal)
	}
}

// A lead in a turn that no wake tells (it runs thread wait) gets until that turn ends.
func TestPassUpPermissionWaitsForTheLeadsTurn(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	lead := e.leadInTurn()
	w := e.writer("Writer", lead.ID)
	e.ask(w.ID)
	e.noneFor(lead.ID)
	if _, err := e.m.Respond(e.ctx(), lead.ID, e.items(lead.ID).Pending[0].RequestID, Decision{Allow: true}); err != nil {
		t.Fatal(err)
	}
	if !e.passedUp(lead.ID).Request.PassedUp.Auto {
		t.Error("not by the app")
	}
}

// A wake that arrives while the lead is in a turn is queued: the turn already running did
// not read it, so its end does not count (the turn the wake starts does: TestBackstopDue).
func TestPassUpPermissionQueuedWakeDoesNotCount(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	lead := e.leadInTurn()
	w := e.writer("Writer", lead.ID)
	if _, err := e.m.Subscribe(e.ctx(), SubscribeOptions{SubscriberID: lead.ID, TargetThreadID: w.ID, Condition: CondAttention, Repeat: true}); err != nil {
		t.Fatal(err)
	}
	e.ask(w.ID)
	e.waitItems(lead.ID, "the wake, queued", func(items []Item) bool { return len(wakes(items)) == 1 })
	own := e.items(lead.ID).Pending
	if len(own) != 1 || own[0].From != "" {
		t.Fatalf("pending = %+v", own)
	}
	if _, err := e.m.Respond(e.ctx(), lead.ID, own[0].RequestID, Decision{Allow: true}); err != nil {
		t.Fatal(err)
	}
	e.waitItems(lead.ID, "its turn ended", hasTurnEnd)
	e.noneFor(lead.ID)
}

// The lead passes the prompt up itself; the user's choice goes straight to the worker, both
// items say it, and the lead is told what the user chose.
func TestPassUpPermissionAnswered(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name     string
		d        Decision
		behavior string
		decision string
		says     []string
	}{
		{"allowed", Decision{Allow: true}, "allow", DecisionAllow, []string{"The user allowed thread \"Writer\"", "do not answer it again"}},
		{"allowed for the session", Decision{Allow: true, ForSession: true}, "allow", DecisionAllowForSession, []string{"allowed for the session"}},
		{"denied with a reason", Decision{Message: "not that file"}, "deny", DecisionDeny, []string{"The user denied thread", "> not that file", "Decide how it goes on"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			e := newEnv(t)
			lead := e.leadInTurn()
			w := e.writer("Writer", lead.ID)
			req := e.ask(w.ID)
			res, err := e.m.PassUp(e.ctx(), lead.ID, w.ID, "")
			if err != nil || res.Kind != PassUpPermission || res.Item.Kind != KindPermission {
				t.Fatalf("pass up = %+v %v", res, err)
			}
			if res.Item.Request.PassedUp.Auto {
				t.Error("by the app")
			}
			e.waitFor(lead.ID, "the lead's own prompt still shown", func(s Thread) bool { return s.PassedUp == 1 })
			if _, err := e.m.Respond(e.ctx(), lead.ID, res.Item.Request.RequestID, tt.d); err != nil {
				t.Fatal(err)
			}
			ans := e.waitSent("the worker's answer", func(m map[string]any) bool {
				r, _ := m["response"].(map[string]any)
				return m["type"] == "control_response" && r["request_id"] == req
			})
			if b := ans["response"].(map[string]any)["response"].(map[string]any)["behavior"]; b != tt.behavior {
				t.Errorf("behavior %v", b)
			}
			wi, _ := lastKind(e.waitItems(w.ID, "answered", func(items []Item) bool {
				q, _ := lastKind(items, KindPermission)
				return q.Request.State != RequestPending
			}), KindPermission)
			li := e.passedUp(lead.ID)
			if wi.Request.Decision != tt.decision || li.Request.Decision != tt.decision || li.Request.Message != wi.Request.Message {
				t.Errorf("worker %+v, lead %+v", wi.Request, li.Request)
			}
			wk := wakes(e.waitItems(lead.ID, "told", func(items []Item) bool { return len(wakes(items)) == 1 }))[0]
			for _, s := range tt.says {
				if !strings.Contains(wk.Text, s) {
					t.Errorf("wake lacks %q:\n%s", s, wk.Text)
				}
			}
			if !strings.Contains(wk.WakeJSON, `"asked": "permission"`) || !strings.Contains(wk.WakeJSON, `"decision": "`+publicvalue.Word(tt.decision)+`"`) {
				t.Errorf("wake json %s", wk.WakeJSON)
			}
			e.waitFor(lead.ID, "the overlay gone", func(s Thread) bool { return s.PassedUp == 0 })
		})
	}
}

// Whoever answers first wins: the prompt answered or gone in the worker withdraws the item
// on the lead, with no wake; and answering the withdrawn item is refused.
func TestPassUpPermissionWithdrawn(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name string
		act  func(e *env, w Thread, req string)
	}{
		// The lead's own thread respond and the user in the worker's thread both answer here.
		{"answered in the worker's thread", func(e *env, w Thread, req string) {
			if _, err := e.m.Respond(e.ctx(), w.ID, req, Decision{Allow: true}); err != nil {
				e.t.Fatal(err)
			}
		}},
		{"the worker's process closed", func(e *env, w Thread, _ string) {
			if err := e.m.Close(e.ctx(), w.ID); err != nil {
				e.t.Fatal(err)
			}
		}},
		{"the worker archived", func(e *env, w Thread, _ string) {
			if _, err := e.m.Archive(e.ctx(), w.ID, true); err != nil {
				e.t.Fatal(err)
			}
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			e := newEnv(t)
			lead := e.stopped("lead")
			w := e.writer("Writer", lead.ID)
			req := e.ask(w.ID)
			it := e.passedUp(lead.ID)
			tt.act(e, w, req)
			items := e.waitItems(lead.ID, "withdrawn", func(items []Item) bool {
				p := passedPerms(items)
				return len(p) == 1 && p[0].Request.State == RequestCancelled
			})
			if q := passedPerms(items)[0]; !strings.Contains(q.Request.Message, "withdrawn") {
				t.Errorf("message %q", q.Request.Message)
			}
			e.waitFor(lead.ID, "the overlay gone", func(s Thread) bool { return s.PassedUp == 0 && !strings.HasPrefix(s.StatusReason, "permission:") })
			if _, err := e.m.Respond(e.ctx(), lead.ID, it.Request.RequestID, Decision{Allow: true}); err == nil {
				t.Error("answered a withdrawn item")
			}
			time.Sleep(50 * time.Millisecond)
			if n := len(wakes(e.items(lead.ID).Items)); n != 0 {
				t.Errorf("%d wakes to the lead", n)
			}
		})
	}
}

// A daemon restart withdraws a passed-up permission prompt: the worker's went with its
// process.
func TestPassUpPermissionRestart(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	lead := e.stopped("lead")
	w := e.writer("Writer", lead.ID)
	e.ask(w.ID)
	e.passedUp(lead.ID)
	e.restart()
	l := e.waitFor(lead.ID, "loaded", func(Thread) bool { return true })
	if l.PassedUp != 0 || strings.HasPrefix(l.StatusReason, "permission: From") {
		t.Errorf("after a restart = %d %q", l.PassedUp, l.StatusReason)
	}
	q := passedPerms(e.items(lead.ID).Items)
	if len(q) != 1 || q[0].Request.State != RequestCancelled || !strings.Contains(q[0].Request.Message, "restarted") {
		t.Errorf("items after a restart = %d", len(q))
		for _, it := range q {
			t.Errorf("  %s: state %v, message %q", it.ID, it.Request.State, it.Request.Message)
		}
	}
}

// A worker's worker: its prompt goes up one level to its lead, shows there as the lead's
// own, and goes up from it to the top by the same rules; the answer at the top reaches the
// worker through both.
func TestPassUpPermissionNested(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	top := e.stopped("top")
	mid := e.worker("mid", top.ID)
	w := e.writer("Writer", mid.ID)
	req := e.ask(w.ID)
	midItem := e.passedUp(mid.ID)
	m := e.waitFor(mid.ID, "mid shows it", func(s Thread) bool { return s.PassedUp == 1 })
	if !strings.HasPrefix(m.StatusReason, "permission: From Writer:") {
		t.Errorf("mid shows %q", m.StatusReason)
	}
	topItem := e.passedUp(top.ID)
	if p := topItem.Request.PassedUp; p.From != mid.ID || p.WorkerRequest != midItem.Request.RequestID || !p.Auto {
		t.Errorf("top's = %+v", p)
	}
	if !strings.HasPrefix(e.waitFor(top.ID, "top shows it", func(s Thread) bool { return s.PassedUp == 1 }).StatusReason, "permission: From mid: Write") {
		t.Error("top's reason")
	}
	if _, err := e.m.Respond(e.ctx(), top.ID, topItem.Request.RequestID, Decision{Allow: true}); err != nil {
		t.Fatal(err)
	}
	e.waitSent("the worker's answer", func(msg map[string]any) bool {
		r, _ := msg["response"].(map[string]any)
		return msg["type"] == "control_response" && r["request_id"] == req
	})
	for _, id := range []string{mid.ID, top.ID} {
		p := passedPerms(e.waitItems(id, "answered", func(items []Item) bool {
			p := passedPerms(items)
			return len(p) == 1 && p[0].Request.State == RequestAllowed
		}))
		if p[0].Request.Decision != DecisionAllow {
			t.Errorf("%s: %+v", id, p[0].Request)
		}
		e.waitFor(id, "the overlay gone", func(s Thread) bool { return s.PassedUp == 0 })
	}
}
