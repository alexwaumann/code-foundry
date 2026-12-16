package gh_test

import (
	"testing"
	"time"

	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/pageop/pageoptest"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// A page that watches the dashboard and one that watches a pull request in it have the same
// checks after one fast poll, without a regular one, and the same revision of it, higher than
// before.
func TestWatchedPagesAgreeAfterAFastPoll(t *testing.T) {
	w := gh.NewFastPollWorld(t)
	d := pageoptest.Deps()
	d.Bus, d.Gh = w.Bus(), api.NewGh(w.Store())
	providers, err := pageop.Providers(d)
	if err != nil {
		t.Fatal(err)
	}
	m, err := plugin.New(plugin.Options{
		Dir: t.TempDir(), DataDir: t.TempDir(), LogDir: t.TempDir(), DB: dbtest.Open(t), Commands: command.NewRegistry(),
		Bus: d.Bus, Providers: providers,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = m.Close() })
	watch := func(op, args string) <-chan plugin.ResourceSnapshot {
		ch, err := m.WatchData(t.Context(), plugin.DataCall{Resource: op, Args: args})
		if err != nil {
			t.Fatal(err)
		}
		return ch
	}
	dashboard, detail := watch("pr.dashboard", `{}`), watch("pr.detail", `{"repo":"o/r","number":1}`)
	agree := func(passed int32) float64 {
		t.Helper()
		var list v1.GetDashboardResponse
		until(t, dashboard, &list, func() bool {
			prs := list.GetAuthored()
			return len(prs) == 1 && prs[0].GetChecks().GetPassed() == passed
		})
		var one v1.GetPullRequestDetailResponse
		until(t, detail, &one, func() bool { return one.GetDetail().GetPullRequest().GetChecks().GetPassed() == passed })
		row, own := list.GetAuthored()[0].GetRevision(), one.GetDetail().GetPullRequest().GetRevision()
		if row != own || own == 0 {
			t.Errorf("with %d passed the dashboard has revision %v, the detail %v", passed, row, own)
		}
		return own
	}
	before := agree(1)
	w.FastPoll(t, 4)
	if after := agree(4); after <= before {
		t.Errorf("the revision went from %v to %v", before, after)
	}
}

// until reads values into v until ok.
func until(t *testing.T, ch <-chan plugin.ResourceSnapshot, v proto.Message, ok func() bool) {
	t.Helper()
	late := time.After(10 * time.Second)
	for {
		select {
		case s := <-ch:
			if s.Err != nil {
				t.Fatal(s.Err)
			}
			proto.Reset(v)
			if err := protojson.Unmarshal(s.Data, v); err != nil {
				t.Fatal(err)
			}
			if ok() {
				return
			}
		case <-late:
			t.Fatalf("the watched %s stays at %v", v.ProtoReflect().Descriptor().Name(), v)
		}
	}
}
