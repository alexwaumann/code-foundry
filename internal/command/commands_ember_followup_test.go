package command_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/ember"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func TestEmberFollowUpReview(t *testing.T) {
	f := newEmberFixture(t)
	f.invoke(t, "ember.enable", nil)
	id := f.store.Snapshot().Status.ThreadID
	resident := command.Context{}.ByAgent(id)
	window := command.Context{Window: true, ActiveView: "thread", ActiveThreadID: id}
	f.threads.PutItems(id,
		thread.Item{ID: "original", Kind: thread.KindUserMessage, Text: "Check Atlas"},
		thread.Item{ID: "later", Kind: thread.KindUserMessage, Text: "Check again in two days"},
		thread.Item{ID: "cancel", Kind: thread.KindUserMessage, Text: "Cancel the check"},
		thread.Item{ID: "wake", Kind: thread.KindUserMessage, Text: "Schedule it", Origin: thread.OriginWake})
	f.invoke(t, "ember.request.add", map[string]string{"id": "original", "title": "Atlas"})
	at := time.Now().Add(48 * time.Hour).UTC().Truncate(time.Millisecond)
	raw := fmt.Sprintf(`[{"action":"create","requestId":"original","project":"Atlas","title":"CI","instruction":"Check PR 42. Never merge.","at":%q}]`, at.Format(time.RFC3339Nano))
	for _, args := range []map[string]string{
		{"item": "wake", "changes": raw}, {"item": "ter", "changes": raw},
		{"item": "later", "changes": strings.Replace(raw, "original", "ginal", 1)},
	} {
		if _, err := f.reg.Invoke(t.Context(), resident, "ember.followup.propose", args); connect.CodeOf(err) != connect.CodeNotFound {
			t.Errorf("expected exact item and request ids for %v, got %v", args, err)
		}
	}
	res, err := f.reg.Invoke(t.Context(), resident, "ember.followup.propose", map[string]string{"item": "later", "changes": raw})
	if err != nil {
		t.Fatal(err)
	}
	p := res.JSON.(pageapi.EmberFollowUpProposal)
	if len(f.store.Snapshot().FollowUps) != 0 || p.ID == "" || p.ItemID != "later" || len(p.Changes) != 1 || p.Changes[0].RequestID != "original" {
		t.Fatalf("proposal applied early or lost its source: %+v", p)
	}
	listed := f.invoke(t, "ember.followup.list", nil)
	for _, part := range []string{"Awaiting your approval", p.ID, "item later", "request original", "Atlas", "Never merge."} {
		if !strings.Contains(listed.Message, part) {
			t.Errorf("%q missing from %s", part, listed.Message)
		}
	}
	decision := map[string]string{"id": p.ID, "decision": "allow"}
	if _, err := f.reg.Invoke(t.Context(), window, "ember.followup.answer", decision); err != nil {
		t.Fatal(err)
	}
	if _, err := f.reg.Invoke(t.Context(), window, "ember.followup.answer", decision); connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("replayed decision: %v", err)
	}
	snap := f.store.Snapshot()
	if len(snap.FollowUps) != 1 || len(snap.FollowUpProposals) != 0 || len(snap.Timers) != 0 {
		t.Fatalf("after approval: %+v", snap)
	}
	first := snap.FollowUps[0]
	if first.State != "scheduled" || !first.At.Equal(at) || first.ID != p.Changes[0].ID {
		t.Fatalf("created: %+v", first)
	}
	cancel := func(rev int) string {
		return fmt.Sprintf(`[{"action":"cancel","id":%q,"revision":%d}]`, first.ID, rev)
	}
	proposal := f.invoke(t, "ember.followup.propose", map[string]string{"item": "cancel", "changes": cancel(first.Revision)}).JSON.(pageapi.EmberFollowUpProposal)
	if proposal.Changes[0].Instruction != first.Instruction || !proposal.Changes[0].PreviousAt.Equal(at) {
		t.Fatalf("cancel lost original details: %+v", proposal)
	}
	moved := f.invoke(t, "ember.followup.act", map[string]string{"id": first.ID, "revision": strconv.Itoa(first.Revision), "action": "move", "at": at.Add(time.Hour).Format(time.RFC3339Nano)}).JSON.(pageapi.EmberFollowUp)
	if moved.Revision != first.Revision+1 || !moved.At.Equal(at.Add(time.Hour)) {
		t.Fatalf("move: %+v", moved)
	}
	decision["id"] = proposal.ID
	if _, err := f.reg.Invoke(t.Context(), window, "ember.followup.answer", decision); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Errorf("stale approval: %v", err)
	}
	decision["decision"] = "deny"
	f.invoke(t, "ember.followup.answer", decision)
	if snap = f.store.Snapshot(); len(snap.FollowUpProposals) != 0 || snap.FollowUps[0].State != "scheduled" {
		t.Fatalf("reject: %+v", snap)
	}
	review := f.invoke(t, "ember.followup.propose", map[string]string{"item": "cancel", "changes": cancel(moved.Revision)}).JSON.(pageapi.EmberFollowUpProposal)
	f.invoke(t, "ember.followup.answer", map[string]string{"id": review.ID, "decision": "allow"})
	if f.store.Snapshot().FollowUps[0].State != "canceled" {
		t.Error("approved cancellation not applied")
	}
}

func TestEmberFollowUpAccess(t *testing.T) {
	f := newEmberFixture(t)
	f.invoke(t, "ember.enable", nil)
	id := f.store.Snapshot().Status.ThreadID
	for _, tc := range []struct {
		name     string
		c        command.Context
		resident bool
	}{
		{"worker", command.Context{}.ByAgent("other"), false},
		{"worker that names Ember", command.Context{ActiveThreadID: id, ActiveView: "thread"}.ByAgent("other"), false},
		{"agent of no thread", command.Context{}.ByAgent(""), false},
		{"a terminal in Ember's thread, with no token", command.Context{Origin: command.OriginCLI, ActiveThreadID: id}, false},
		{"page", command.Context{Origin: command.OriginPage, ActiveThreadID: id, ActiveView: "thread"}, false},
		{"plugin", command.Context{Origin: command.OriginPlugin, ActiveThreadID: id, ActiveView: "thread"}, false},
		{"unknown", command.Context{Origin: command.OriginUnknown}, false},
		{"resident", command.Context{}.ByAgent(id), true},
		{"resident that names another thread", command.Context{ActiveThreadID: "other", ActiveView: "thread"}.ByAgent(id), true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			deny := func(verb string, args map[string]string) {
				t.Helper()
				_, err := f.reg.Invoke(t.Context(), tc.c, "ember.followup."+verb, args, command.Confirmed(true))
				if _, absent := errors.AsType[*command.AbsentError](err); !absent && connect.CodeOf(err) != connect.CodePermissionDenied {
					t.Errorf("%s %v: %v", verb, args, err)
				}
			}
			if !tc.resident {
				deny("list", nil)
				deny("propose", map[string]string{"item": "item", "changes": "[]"})
				for _, action := range []string{"ask", "deliver"} {
					deny("act", map[string]string{"id": "fu-id", "revision": "3", "action": action, "text": "hello"})
				}
			}
			for _, action := range []string{"move", "cancel", "run", "answer"} {
				deny("act", map[string]string{"id": "fu-id", "revision": "3", "action": action})
			}
			for _, decision := range []string{"allow", "deny"} {
				deny("answer", map[string]string{"id": "proposal", "decision": decision})
			}
		})
	}
}

// Stand in for a running wake. The store owns wake lifetime and checks the
// receipt. Here we check what the registry accepts and forwards.
type followUpRecorder struct {
	command.EmberBackend
	board   ember.Snapshot
	actions []ember.FollowUpAction
	changes []ember.FollowUpChange
}

func (b *followUpRecorder) Snapshot() *ember.Snapshot { return &b.board }

func (b *followUpRecorder) ActOnFollowUp(_ context.Context, a ember.FollowUpAction) (ember.FollowUp, error) {
	b.actions = append(b.actions, a)
	return ember.FollowUp{ID: a.ID, Revision: a.Revision + 1, State: "delivered", Outcome: a.Text}, nil
}

func (b *followUpRecorder) ProposeFollowUps(_ context.Context, item string, changes []ember.FollowUpChange) (ember.FollowUpProposal, error) {
	b.changes = changes
	return ember.FollowUpProposal{ID: "proposal", ItemID: item, Changes: changes}, nil
}

func followUpCommands(t *testing.T) (*command.Registry, *followUpRecorder, command.Context) {
	t.Helper()
	b := &followUpRecorder{}
	b.board.Status.ThreadID = "ember"
	r := command.NewRegistry()
	if err := command.RegisterEmber(r, command.EmberDeps{Ember: b, Now: func() time.Time { return time.Date(2027, 3, 13, 2, 0, 0, 0, time.UTC) }}); err != nil {
		t.Fatal(err)
	}
	return r, b, command.Context{}.ByAgent("ember")
}

func TestEmberFollowUpPreview(t *testing.T) {
	r, b, c := followUpCommands(t)
	// It's Friday evening in Chicago. Saturday is still on standard time.
	// Thursday is on daylight time. Keep local times even when stored in UTC.
	for i, v := range []struct {
		title, project, state string
		hour                  int
	}{
		{"Docs checks", "Atlas", "scheduled", 17},
		{"Release checks", "Atlas", "scheduled", 15},
		{"CI checks", "Atlas", "scheduled", 12},
		{"Later checks", "Atlas", "scheduled", 18},
		{"Old checks", "Atlas", "canceled", 15},
		{"Other checks", "Atlas II", "scheduled", 12},
		{"Publish", "Atlas", "scheduled", 14},
		{"Slow checks", "Atlas", "scheduled", 12},
		{"Sunday checks", "Atlas", "scheduled", 36},
	} {
		b.board.FollowUps = append(b.board.FollowUps, ember.FollowUp{ID: fmt.Sprintf("id-%d", i), Revision: i + 2, Title: v.title, Project: v.project, State: v.state, RequestID: "original", At: time.Date(2027, 3, 13, v.hour+6, 0, 0, 0, time.UTC)})
	}
	args := map[string]string{"day": "tomorrow", "from": "12:00", "to": "18:00", "zone": "America/Chicago", "project": "atlas", "title": "CHECKS", "exclude": "release checks\nSlow", "move-to": "2027-03-18"}
	res, err := r.Invoke(t.Context(), c, "ember.followup.list", args)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := res.EncodeJSON()
	if err != nil {
		t.Fatal(err)
	}
	var list struct {
		FollowUps []ember.FollowUp
		Changes   json.RawMessage
	}
	if err := json.Unmarshal([]byte(raw), &list); err != nil {
		t.Fatal(err)
	}
	if len(list.FollowUps) != 2 || list.FollowUps[0].ID != "id-2" || list.FollowUps[1].ID != "id-0" ||
		!strings.Contains(raw, "2027-03-18T12:00:00-05:00") || !strings.Contains(raw, "2027-03-18T17:00:00-05:00") ||
		!strings.Contains(res.Message, "id-2@4") || len(b.changes) != 0 {
		t.Fatalf("bad preview: %s / %s", raw, res.Message)
	}
	if _, err := r.Invoke(t.Context(), c, "ember.followup.propose", map[string]string{"item": "new", "changes": string(list.Changes)}); err != nil {
		t.Fatal(err)
	}
	if len(b.changes) != 2 || b.changes[0].Revision != 4 || b.changes[1].Revision != 2 ||
		b.changes[0].ID != "id-2" || b.changes[1].ID != "id-0" ||
		b.changes[0].At.UTC().Hour() != 17 || b.board.FollowUps[2].At.UTC().Hour() != 18 {
		t.Fatalf("preview should transfer unchanged: %+v", b.changes)
	}
	for _, v := range []struct {
		day  string
		hour int
	}{{"2027-03-14", 2}, {"2027-11-07", 1}} {
		b.board.FollowUps[0].At = time.Date(2027, 3, 13, v.hour+6, 30, 0, 0, time.UTC)
		if _, err := r.Invoke(t.Context(), c, "ember.followup.list", map[string]string{"id": "id-0", "zone": "America/Chicago", "move-to": v.day}); !errors.Is(err, command.ErrInvalidArgs) || !strings.Contains(err.Error(), "missing or repeated") {
			t.Errorf("accepted ambiguous clock on %s: %v", v.day, err)
		}
	}
	// Follow-ups that could not be read: the list says why, in its text and its JSON, as the read does.
	b.board.FollowUpError = "cannot load schedule"
	res, err = r.Invoke(t.Context(), c, "ember.followup.list", nil)
	if err != nil || !strings.Contains(res.Message, "Follow-ups could not be read: cannot load schedule") {
		t.Errorf("schedule error: %v, %q", err, res.Message)
	}
	if got, _ := res.JSON.(pageapi.EmberFollowUpListResult); got.Error != b.board.FollowUpError {
		t.Errorf("schedule error in the JSON: %+v", res.JSON)
	}
}

func TestEmberFollowUpReports(t *testing.T) {
	r, b, resident := followUpCommands(t)
	user := command.Context{Origin: command.OriginCLI}
	for _, call := range []struct {
		caller command.Context
		args   map[string]string
	}{
		{resident, map[string]string{"id": "first", "revision": "3", "action": "deliver", "text": "All clear"}},
		{resident, map[string]string{"id": "second", "revision": "8", "action": "ask", "text": "Which?", "choices": `["A","B"]`}},
		{user, map[string]string{"id": "second", "revision": "9", "action": "answer", "text": "Something else"}},
		{user, map[string]string{"id": "missed", "revision": "3", "action": "run"}},
		{user, map[string]string{"id": "missed", "revision": "4", "action": "cancel"}},
	} {
		res, err := r.Invoke(t.Context(), call.caller, "ember.followup.act", call.args)
		if err != nil {
			t.Fatal(err)
		}
		got := res.JSON.(pageapi.EmberFollowUp)
		if got.ID != call.args["id"] || strconv.Itoa(got.Revision-1) != call.args["revision"] || !strings.Contains(res.Message, fmt.Sprintf("%s@%d", got.ID, got.Revision)) {
			t.Errorf("receipt: %+v", res)
		}
	}
	if len(b.actions) != 5 || b.actions[0].Text != "All clear" || !slices.Equal(b.actions[1].Choices, []string{"A", "B"}) || b.actions[2].Text != "Something else" {
		t.Errorf("reports: %+v", b.actions)
	}
}

func TestEmberFollowUpValidation(t *testing.T) {
	r, b, resident := followUpCommands(t)
	user := command.Context{Origin: command.OriginCLI}
	for _, action := range []string{"ask", "deliver"} {
		args := map[string]string{"id": "first", "revision": "3", "action": action, "text": "hello"}
		if _, err := r.Invoke(t.Context(), user, "ember.followup.act", args); connect.CodeOf(err) != connect.CodePermissionDenied {
			t.Errorf("user reporting %s: %v", action, err)
		}
	}
	refuse := func(verb string, args map[string]string) {
		t.Helper()
		caller := user
		if args["action"] == "ask" || args["action"] == "deliver" {
			caller = resident
		}
		if _, err := r.Invoke(t.Context(), caller, "ember.followup."+verb, args); !errors.Is(err, command.ErrInvalidArgs) {
			t.Errorf("accepted invalid %s %v or wrong error: %v", verb, args, err)
		}
	}
	refuse("answer", map[string]string{"id": "proposal"})
	refuse("answer", map[string]string{"id": "proposal", "decision": "maybe"})
	refuse("answer", map[string]string{"id": "proposal", "decision": "allow", "changes": "[]"})
	for _, args := range []map[string]string{
		{"zone": "Nowhere/Here"}, {"day": "2027-02-29"}, {"from": "noon"}, {"to": "24:00"},
		{"from": "15:00", "to": "12:00"}, {"move-to": "Thursday"}, {"move-to": "2027-03-14", "state": "running"},
		{"exclude": " "}, {"move-to": "2027-03-18", "exclude": ""}, {"move-to": "2027-03-18", "project": ""},
	} {
		refuse("list", args)
	}
	for _, raw := range []string{
		"null", "{}", "[]", "[null]", "[[]]", `[{"action":"cancel","id":"x","revision":1}] []`,
		`[{"action":"cancel","id":"x","revision":1,"id":"y"}]`,
		`[{"action":"cancel","id":"x","revision":1,"previousAt":null}]`,
		`[{"action":"cancel","ID":"x","revision":1}]`,
		`[{"action":"cancel","id":"x","revision":"1"}]`,
		`[{"action":"cancel","id":"x","revision":0}]`,
		`[{"action":"cancel","id":"x","revision":1.5}]`,
		`[{"action":"cancel","id":"x","revision":1,"at":"2027-01-01T10:00:00Z"}]`,
		`[{"action":"cancel","id":"x","revision":1},{"action":"move","id":"y","revision":1}]`,
		`[{"action":"move","id":"x","revision":1,"title":"changed","at":"2027-01-01T10:00:00Z"}]`,
		`[{"action":"create","requestId":"x","title":"title","at":"2027-03-14T10:00:00Z"}]`,
		`[{"action":"create","requestId":"x","title":"title","instruction":"check","at":"2027-03-14T10:00:00Z","id":"chosen"}]`,
		`[{"action":"create","requestId":"x","title":"title","instruction":"check","at":"2027-03-14T10:00:00Z","project":null}]`,
		`[{"action":"deliver","id":"x","revision":1}]`,
	} {
		refuse("propose", map[string]string{"item": "item", "changes": raw})
	}
	for _, at := range []string{"2027-03-12", "12:00", "2027-03-12T12:00:00", "2027-03-12T2:00:00Z", "2027-03-12T12:00:00+24:00", "2027-03-12T12:00:00-05:60", "2027-02-30T12:00:00Z", "2027-03-12T12:00:00.1234567890Z"} {
		refuse("act", map[string]string{"id": "x", "action": "move", "revision": "1", "at": at})
		refuse("propose", map[string]string{"item": "item", "changes": fmt.Sprintf(`[{"action":"move","id":"x","revision":1,"at":%q}]`, at)})
	}
	for _, choices := range []string{"[]", "null", "a,b", `["a",2]`, `["a",null]`, `["a","  "]`, `["a"] false`} {
		refuse("act", map[string]string{"id": "x", "action": "ask", "revision": "1", "text": "Which?", "choices": choices})
	}
	for _, args := range []map[string]string{
		{"action": "cancel", "revision": "0"}, {"action": "cancel", "revision": "1", "at": "2027-03-14T12:00:00Z"},
		{"action": "run", "text": "yes", "revision": "1"}, {"action": "deliver", "text": " ", "revision": "1"},
		{"action": "answer", "text": "ok", "revision": "1", "choices": `["a"]`}, {"action": "move", "revision": "1"},
	} {
		args["id"] = "x"
		refuse("act", args)
	}
	if len(b.actions) != 0 || len(b.changes) != 0 {
		t.Fatalf("invalid input reached store: %+v", b)
	}
}
