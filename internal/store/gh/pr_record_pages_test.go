package gh_test

import (
	"encoding/json"
	"reflect"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/pageop/pageoptest"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A page that watches the dashboard and one that watches a pull request in it have the same
// of it after one fast poll, without a regular one, with a higher revision than before. The
// checks of the detail's commit are the same too.
func TestWatchedPagesAgreeAfterAFastPoll(t *testing.T) {
	w := gh.NewFastPollWorld(t)
	d := pageoptest.Deps()
	prs := api.NewGh(w.Store())
	d.Bus, d.Gh, d.PullRequests = w.Bus(), prs, prs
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
		counted := func(p pageapi.PullRequest) bool { return p.Checks != nil && p.Checks.Passed == passed }
		row := until(t, dashboard, func(list pageapi.Dashboard) bool {
			return len(list.Authored.Items) == 1 && counted(list.Authored.Items[0])
		}).Authored.Items[0]
		one := until(t, detail, func(one pageapi.PullRequestDetail) bool { return counted(one.PullRequest) })
		if !reflect.DeepEqual(row, one.PullRequest) || row.Revision == 0 {
			t.Errorf("with %d passed the dashboard has %+v, the detail %+v", passed, row, one.PullRequest)
		}
		if !reflect.DeepEqual(*row.Checks, one.Commit.Checks.CheckRollup) || !one.Commit.Current {
			t.Errorf("with %d passed the dashboard has %+v, the detail's commit %+v", passed, row.Checks, one.Commit)
		}
		return row.Revision
	}
	before := agree(1)
	w.FastPoll(t, 4)
	if after := agree(4); after <= before {
		t.Errorf("the revision went from %v to %v", before, after)
	}
}

// until returns the first value that is ok.
func until[T any](t *testing.T, ch <-chan plugin.ResourceSnapshot, ok func(T) bool) (v T) {
	t.Helper()
	late := time.After(10 * time.Second)
	for {
		select {
		case s := <-ch:
			if s.Err != nil {
				t.Fatal(s.Err)
			}
			v = *new(T)
			if err := json.Unmarshal(s.Data, &v); err != nil {
				t.Fatal(err)
			}
			if ok(v) {
				return v
			}
		case <-late:
			t.Fatalf("the watched value stays at %+v", v)
		}
	}
}
