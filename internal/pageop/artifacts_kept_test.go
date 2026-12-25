package pageop_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/store/artifact"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/thread/threadtest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// artifact.list leaves out what Ember's thread alone links, for another thread, a page and a
// plugin, and Ember among the links of the others; the user and Ember see it all. A page of the
// list is as long for those and its cursor names none that they do not see, and a watch gets
// it once a worker links it.
func TestArtifactListKeepsEmbers(t *testing.T) {
	dir, db := t.TempDir(), dbtest.Open(t)
	synctest.Test(t, func(t *testing.T) {
		d := deps()
		threads := threadtest.New(d.Bus)
		d.Threads = pageop.NewThreads(threads, pageop.ThreadMessages{})
		threads.Put(thread.Thread{ID: emberThread, Kind: thread.KindResident, ResidentName: "ember"})
		threads.Put(thread.Thread{ID: "s-1", ProjectID: "p1"})
		for _, id := range []string{emberThread, "s-1"} {
			if _, err := db.Exec(`INSERT INTO threads (id, project_id, worktree_path, created_at, state) VALUES (?, '', '/web', 1, 4)`, id); err != nil {
				t.Fatal(err)
			}
		}
		store, err := artifact.New(t.Context(), artifact.Options{DB: db, Bus: d.Bus, Thread: func(id string) (artifact.Thread, bool) {
			th, ok := threads.Snapshot().Thread(id)
			return artifact.Thread{CreatedBy: th.CreatedBy, ProjectIDs: th.Projects(), Resident: th.Kind == thread.KindResident}, ok
		}})
		if err != nil {
			t.Fatal(err)
		}
		d.Artifacts = store
		names := map[string]string{}
		attach := func(threadID, name string) *artifact.Artifact {
			t.Helper()
			p := filepath.Join(dir, name)
			if err := os.WriteFile(p, nil, 0o600); err != nil {
				t.Fatal(err)
			}
			time.Sleep(time.Second)
			a, _, err := store.Attach(t.Context(), threadID, artifact.Attached, artifact.Attachment{Files: []string{p}})
			if err != nil {
				t.Fatal(err)
			}
			names[a.ID] = name
			return a
		}
		attach("s-1", "work.html")
		attach(emberThread, "both.html")
		attach("s-1", "both.html")
		private := attach(emberThread, "talk.md")
		m := manager(t, d)

		user, ember, worker, page := command.Asker{}, command.Asker{Agent: true, Thread: emberThread}, command.Asker{Agent: true, Thread: "s-1"}, command.Asker{Outside: true}
		list := func(by command.Asker, args string) (out string, res pageapi.ArtifactListResult, links string) {
			t.Helper()
			got := m.ReadData(t.Context(), plugin.DataCall{Resource: "artifact.list", Args: args, By: by})
			if got.Err != nil {
				return told(got), res, ""
			}
			if err := json.Unmarshal(got.Data, &res); err != nil {
				t.Fatal(err)
			}
			var items, threads []string
			for _, a := range res.Items {
				items = append(items, names[a.ID])
				if names[a.ID] == "both.html" {
					for _, l := range a.Threads {
						threads = append(threads, l.ThreadID)
					}
				}
			}
			return strings.Join(items, " "), res, strings.Join(threads, " ")
		}
		for _, tc := range []struct {
			name      string
			by        command.Asker
			all, both string
		}{
			{"the user", user, "talk.md both.html work.html", emberThread + " s-1"},
			{"Ember", ember, "talk.md both.html work.html", emberThread + " s-1"},
			{"another thread", worker, "both.html work.html", "s-1"},
			{"a page or a plugin", page, "both.html work.html", "s-1"},
		} {
			if got, _, links := list(tc.by, `{}`); got != tc.all || links != tc.both {
				t.Errorf("%s: artifact.list = %q, both.html linked by %q; want %q, %q", tc.name, got, links, tc.all, tc.both)
			}
			got, _, _ := list(tc.by, `{"artifact":"`+private.ID+`"}`)
			if kept := tc.all != "talk.md both.html work.html"; strings.HasPrefix(got, string(pageapi.NotFound)) != kept {
				t.Errorf("%s: artifact.list of Ember's own = %q", tc.name, got)
			}
			if got, _, _ := list(tc.by, `{"thread":"`+emberThread+`"}`); tc.by == worker && got != "" {
				t.Errorf("%s: what Ember links = %q, want none", tc.name, got)
			}
		}
		if got, first, _ := list(worker, `{"limit":1}`); got != "both.html" || !first.More || strings.Contains(first.Next, private.ID) {
			t.Errorf("a page of one = %q, %+v", got, first)
		} else if rest, _, _ := list(worker, `{"limit":1,"after":"`+first.Next+`"}`); rest != "work.html" {
			t.Errorf("the next page = %q", rest)
		}

		// Once Ember gives it to a worker, the others have it, without Ember among its links.
		ch, err := m.WatchData(t.Context(), plugin.DataCall{Resource: "artifact.list", Args: `{}`, By: worker})
		if err != nil {
			t.Fatal(err)
		}
		synctest.Wait()
		<-ch
		if _, _, err := store.Link(t.Context(), private.ID, "s-1", artifact.Manual, true); err != nil {
			t.Fatal(err)
		}
		synctest.Wait()
		time.Sleep(2 * time.Second)
		synctest.Wait()
		var got pageapi.ArtifactListResult
		select {
		case res := <-ch:
			if err := json.Unmarshal(res.Data, &got); err != nil {
				t.Fatal(err)
			}
		default:
			t.Fatal("the watch got nothing when Ember gave its artifact to a worker")
		}
		i := slices.IndexFunc(got.Items, func(a pageapi.Artifact) bool { return a.ID == private.ID })
		if i < 0 || len(got.Items[i].Threads) != 1 || got.Items[i].Threads[0].ThreadID != "s-1" {
			t.Errorf("after the worker's link: %+v", got.Items)
		}
	})
}
