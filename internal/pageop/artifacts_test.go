package pageop_test

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/store/artifact"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/thread/threadtest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// artifact.list: what each argument leaves, the pages of a longer list, and what makes one that
// is followed read again.
func TestArtifactList(t *testing.T) {
	dir, db := t.TempDir(), dbtest.Open(t)
	versions := filepath.Join(t.TempDir(), "versions")
	t.Cleanup(func() { // kept versions are read-only
		_ = filepath.WalkDir(versions, func(p string, d fs.DirEntry, err error) error {
			if err == nil && d.IsDir() {
				_ = os.Chmod(p, 0o700)
			}
			return nil
		})
	})
	synctest.Test(t, func(t *testing.T) {
		d := deps()
		threads := threadtest.New(d.Bus)
		d.Threads = pageop.NewThreads(threads, pageop.ThreadMessages{})
		for id, project := range map[string]string{"s-1": "p1", "s-2": "p2", "s-3": ""} {
			threads.Put(thread.Thread{ID: id, ProjectID: project})
			if _, err := db.Exec(`INSERT INTO threads (id, project_id, worktree_path, created_at, state) VALUES (?, '', '/web', 1, 4)`, id); err != nil {
				t.Fatal(err)
			}
		}
		store, err := artifact.New(t.Context(), artifact.Options{DB: db, Bus: d.Bus, Versions: versions, Thread: func(id string) (artifact.Thread, bool) {
			th, ok := threads.Snapshot().Thread(id)
			return artifact.Thread{CreatedBy: th.CreatedBy, ProjectIDs: th.Projects()}, ok
		}})
		if err != nil {
			t.Fatal(err)
		}
		d.Artifacts = store
		ids := map[string]string{}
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
			ids[a.ID] = name
			return a
		}
		one := attach("s-1", "one.html")
		two := attach("s-2", "two.md")
		both := attach("s-1", "both.html")
		attach("s-2", "both.html")
		off := attach("s-3", "off.html")
		if _, _, err := store.Link(t.Context(), off.ID, "s-3", artifact.Manual, false); err != nil {
			t.Fatal(err)
		}

		m := manager(t, d)
		names := func(args string) (out string, res pageapi.ArtifactListResult) {
			t.Helper()
			res = read[pageapi.ArtifactListResult](t, m, "artifact.list", args)
			var got []string
			for _, a := range res.Items {
				got = append(got, ids[a.ID])
			}
			return strings.Join(got, " "), res
		}
		for args, want := range map[string]string{
			`{}`:                                   "both.html two.md one.html",
			`{"thread":"s-1"}`:                     "both.html one.html",
			`{"thread":"s-3"}`:                     "",
			`{"project":"p2"}`:                     "both.html two.md",
			`{"project":"p1","thread":"s-2"}`:      "both.html",
			fmt.Sprintf(`{"artifact":%q}`, one.ID): "one.html",
			`{"limit":2}`:                          "both.html two.md",
		} {
			if got, _ := names(args); got != want {
				t.Errorf("artifact.list %s = %q, want %q", args, got, want)
			}
		}
		got, first := names(`{"limit":2}`)
		if !first.More || first.Next == "" {
			t.Fatalf("the first page of two (%s) says that it is the last: %+v", got, first)
		}
		if rest, last := names(fmt.Sprintf(`{"limit":2,"after":%q}`, first.Next)); rest != "one.html" || last.More || last.Next != "" {
			t.Errorf("the second page = %q, %+v", rest, last)
		}
		if a := first.Items[0]; a.ID != both.ID || a.Kind != pageapi.ArtifactPage || !slices.Equal(a.ProjectIDs, []string{"p1", "p2"}) || len(a.Threads) != 2 || a.Threads[0].ThreadID != "s-1" {
			t.Errorf("a record = %+v", a)
		}
		for args, want := range map[string]pageapi.ErrorCode{
			`{"artifact":"a-nope"}`: pageapi.NotFound, fmt.Sprintf(`{"artifact":%q}`, off.ID): pageapi.NotFound, `{"thread":"s-nope"}`: pageapi.NotFound,
			`{"after":"nope"}`: pageapi.Invalid,
		} {
			res := m.ReadData(context.Background(), plugin.DataCall{Resource: "artifact.list", Args: args})
			if code := pageapi.CodeOf(res.Err); code != want {
				t.Errorf("artifact.list %s: %v, want %s", args, res.Err, want)
			}
		}

		if res := m.ReadData(t.Context(), plugin.DataCall{Resource: "artifact.list", Args: `{"limit":201}`}); !errors.Is(res.Err, plugin.ErrInvalidArgument) {
			t.Errorf("more than the limit: %v", res.Err)
		}

		// The library, and one with its versions.
		if _, err := store.Save(t.Context(), two.ID, true); err != nil {
			t.Fatal(err)
		}
		for args, want := range map[string]string{`{"saved":true}`: "two.md", `{"saved":false}`: "both.html one.html"} {
			if got, _ := names(args); got != want {
				t.Errorf("artifact.list %s = %q, want %q", args, got, want)
			}
		}
		if _, res := names(fmt.Sprintf(`{"artifact":%q}`, two.ID)); len(res.Items) != 1 || !res.Items[0].Saved || res.Items[0].Current != 1 ||
			len(res.Items[0].Versions) != 1 || res.Items[0].Versions[0].ThreadID != "s-2" {
			t.Errorf("the saved one = %+v", res.Items)
		}
		if _, res := names(`{"saved":false}`); res.Items[0].Versions == nil || len(res.Items[0].Versions) != 0 {
			t.Errorf("one never saved has versions %#v, want []", res.Items[0].Versions)
		}

		f := follow(t, d, map[string]string{"artifact.list": `{"project":"p1"}`})
		f.want("at first", map[string][]string{"artifact.list": {one.ID, both.ID}})
		title := "Usage"
		if _, err := store.Describe(t.Context(), one.ID, artifact.Texts{Title: &title}); err != nil {
			t.Fatal(err)
		}
		f.want("a new title", map[string][]string{"artifact.list": {`"title":"Usage"`}})
		attach("s-2", "other.md")
		f.want("one of another project", nil)
		if err := threads.Remove(t.Context(), "s-1"); err != nil {
			t.Fatal(err)
		}
		store.ThreadRemoved("s-1")
		if last := f.want("its thread is gone", map[string][]string{"artifact.list": {`"items":[]`}}); last["artifact.list"] == "" {
			t.Error("a removed thread's artifacts are still listed")
		}
	})
}
