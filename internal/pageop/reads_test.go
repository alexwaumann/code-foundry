package pageop_test

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protoreflect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/publicvalue"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

const head = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

// What the types cannot say about the arguments. None of it reaches what would be read.
func TestWrongArguments(t *testing.T) {
	m := manager(t, deps())
	revision := strings.Repeat("f", 64)
	at := func(rest string) string { return `{"repo":"o/r","number":7,"head":"` + head + `"` + rest + `}` }
	side := func(rest string) string { return `{"repo":"o/r","number":7,"side":"` + head + `"` + rest + `}` }
	for op, args := range map[string][]string{
		"pr.list": {
			`{"projects":true}`, `{"relation":"mine"}`, `{"branch":"topic"}`, `{"repo":"o/r","branch":"topic","relation":"authored"}`,
			`{"repo":"a/.."}`, `{"state":"draft"}`, `{"limit":0}`, `{"query":"` + strings.Repeat("a", 257) + `"}`,
		},
		"pr.reviewers": {`{"repo":"o/r"}`, `{"repo":"o/r","number":7,"query":"` + strings.Repeat("a", 257) + `"}`},
		"diff.get": {
			`{"repo":"o/r","number":7,"head":"HEAD"}`, at(`,"path":"x"`), at(`,"base":"main"`), at(`,"base":"abc1234"`),
			at(`,"after":"-1.0.x"`), at(`,"after":"1"`), at(`,"after":"1.` + revision + `"`), at(`,"after":"0.0.` + revision + `"`),
			at(`,"after":".0.` + revision + `"`), at(`,"after":"1.-1.` + revision + `"`), at(`,"after":"1.0."`), at(`,"paths":["a"]`),
		},
		"diff.file": {
			side(``), side(`,"path":""`), side(`,"path":"/absolute"`), side(`,"path":"../escape"`), side(`,"path":"a/../b"`), side(`,"path":"."`),
			`{"repo":"o/r","number":7,"side":"HEAD","path":"a"}`, `{"repo":"o/r","number":7,"path":"a"}`,
		},
		"pr.image": {
			`{"repo":"o/r","number":7}`, `{"repo":"o/r","number":0,"url":"` + "https://github.com/user-attachments/assets/photo" + `"}`,
			`{"repo":"o/r","number":7,"url":"https://github.com/other"}`, `{"repo":"o/r","number":7,"url":"https://example.com/img"}`,
			`{"repo":"o/r","number":7,"url":"file:///tmp/test"}`, `{"repo":"o/r","number":7,"url":"https://user@avatars.githubusercontent.com/user"}`,
			`{"repo":"o/r","number":7,"url":"http://raw.githubusercontent.com/i"}`, `{"repo":"o/r","number":7,"url":"` + "https://github.com/user-attachments/assets/photo" + `/../../x"}`,
			`{"repo":"o/r","number":7,"url":"https://raw.githubusercontent.com/` + strings.Repeat("a", 4096) + `"}`,
		},
		"thread.list":        {`{"every":true}`, `{"all":"yes"}`, `{"archived":"false"}`, `{"limit":1.2}`, `{"limit":0}`, `{"limit":-1}`, `{"status":"asleep"}`, `{"state":"busy"}`},
		"thread.read":        {`{}`, `{"thread":""}`, `{"thread":"  "}`, `{"thread":123}`},
		"project.list":       {`{"group":"all"}`},
		"workspace.list":     {`{"id":"w-1"}`},
		"worktree.list":      {`{"projectId":"p"}`},
		"git.log":            {`{}`, `{"worktree":"/w","project":"p","limit":-1}`, `{"worktree":"/w","project":"p","commit":"` + head + `","limit":5}`},
		"git.branch.list":    {`{}`, `{"project":"p","limit":2001}`},
		"project.inspect":    {`{}`, `{"path":""}`},
		"worktree.cleanable": {`{}`, `{"project":""}`, `{"project":7}`},
		// A trusted file has no thread of its own.
		"pr.get": {
			`{}`, `{"thread":"s-1"}`, `{"repo":"o/r"}`, `{"number":7}`, `{"repo":"nowhere","number":7}`, `{"repo":"a/..","number":1}`,
			`{"repo":"o/r","number":0}`, `{"repo":"o/r","number":-1}`, `{"repo":"o/r","number":1.5}`, `{"repo":"o/r","number":7,"fresh":"yes"}`,
		},
		"repo.get":    {`{}`, `{"repo":"nowhere"}`, `{"repo":"a/.."}`},
		"repo.search": {`{}`, `{"query":" "}`, `{"query":"` + strings.Repeat("a", 257) + `"}`},

		"action.list":   {`{"id":"a"}`, `{"action":7}`},
		"action.runs":   {`{"id":"r"}`, `{"run":7}`},
		"action.output": {`{"run":""}`, `{"run":"r","limit":0}`, `{"run":"r","before":0}`},
		"terminal.list": {`{"id":"t"}`, `{"terminal":7}`},
		"terminal.text": {`{"terminal":""}`, `{"terminal":"t","rows":0}`, `{"terminal":"t","before":0}`},

		"settings.get":      {`{"keys":"theme"}`, `{"keys":[""]}`, `{"keys":["theme"," "]}`, `{"keys":[" "]}`},
		"backdrop.read":     {`{}`, `{"name":"a.png","offset":-1}`},
		"theme.list":        {`{"theme":"../x"}`},
		"notification.list": {`{"closed":true}`, `{"closed":-1}`, `{"closed":501}`},
		"skill.search":      {`{"limit":0}`, `{"limit":501}`, `{"after":"50"}`, `{"after":"0.x"}`, `{"kind":"SKILL_KIND_PLUGIN"}`, `{"tier":"public"}`},
		"plugin.list":       {`{"plugin":" "}`, `{"name":"a"}`},
		"plugin.logs":       {`{}`, `{"plugin":"a","limit":0}`, `{"plugin":"a","limit":1001}`, `{"plugin":"a","before":0}`},
	} {
		for _, raw := range args {
			got := m.ReadArtifactResource(t.Context(), op, raw)
			if plugin.ReadErrorCode(got.Err) != pageapi.Invalid || got.Data != nil {
				t.Errorf("%s %s: %v", op, raw, got.Err)
			}
		}
	}
}

// diffGitHub has one pull request with a patch.
type diffGitHub struct {
	pageop.GitHub
	head  string
	base  string // the pull request's, that of the patch if it is empty
	patch *v1.GetPullRequestDiffResponse
	asked []string
}

func (g *diffGitHub) GetPullRequestDetail(_ context.Context, q *connect.Request[v1.GetPullRequestDetailRequest]) (*connect.Response[v1.GetPullRequestDetailResponse], error) {
	g.asked = append(g.asked, fmt.Sprintf("detail refresh=%t", q.Msg.GetRefresh()))
	return connect.NewResponse(&v1.GetPullRequestDetailResponse{Detail: &v1.PullRequestDetail{PullRequest: &v1.PullRequest{HeadSha: g.head, BaseSha: cmp.Or(g.base, g.patch.GetBaseSha())}}}), nil
}

func (g *diffGitHub) GetPullRequestDiff(_ context.Context, q *connect.Request[v1.GetPullRequestDiffRequest]) (*connect.Response[v1.GetPullRequestDiffResponse], error) {
	g.asked = append(g.asked, fmt.Sprintf("diff %s#%d refresh=%t", q.Msg.GetRepoSlug(), q.Msg.GetNumber(), q.Msg.GetRefresh()))
	return connect.NewResponse(proto.CloneOf(g.patch)), nil
}

// The parts are those of one patch, each small enough for the host's limit, and add up to it
// byte for byte, also where a part ends in the middle of a character.
func TestDiffParts(t *testing.T) {
	const part = 1 << 20
	github := &diffGitHub{head: head, patch: &v1.GetPullRequestDiffResponse{
		HeadSha: head, BaseSha: strings.Repeat("c", 40), Truncated: true,
		Diff: strings.Repeat("x", part-1) + "😺" + strings.Repeat("\x00", 3*part-3),
	}}
	d := deps()
	d.Gh = github
	m := manager(t, d)
	read := func(offset int, revision string) (out diffPart, err error) {
		args := map[string]any{"repo": "O/R", "number": 7, "head": strings.ToUpper(head)}
		if offset > 0 || revision != "" {
			args["after"] = fmt.Sprintf("%d.0.%s", offset, revision)
		}
		raw, _ := json.Marshal(args)
		got := m.ReadArtifactResource(t.Context(), "diff.get", string(raw))
		if got.Err == nil {
			out = partOf(t, got.Data)
		}
		return out, got.Err
	}
	var whole strings.Builder
	var revision string
	next := 0
	for n := range 4 {
		got, err := read(next, revision)
		if err != nil || !got.Truncated || got.Size != len(github.patch.Diff) || (got.Next > 0) != (n < 3) || got.HeadSHA != head || got.BaseSHA != github.patch.BaseSha || len(got.Etag) != 64 {
			t.Fatalf("part %d: %.200v %v", n, got, err)
		}
		// A part of text is text, and one whose escapes would make it too long has its bytes.
		if (n == 0) != (got.Text != nil) {
			t.Fatalf("part %d: text %v", n, got.Text != nil)
		}
		whole.WriteString(patchText(got))
		if revision = got.Etag; got.Next > 0 {
			if next = got.Next; next != whole.Len() {
				t.Fatalf("part %d: next %d after %d bytes", n, next, whole.Len())
			}
		}
	}
	if whole.String() != github.patch.Diff {
		t.Fatal("the parts are not the patch")
	}
	// Only the first asks for the pull request, and none asks GitHub for what the store has.
	diff := "diff o/r#7 refresh=false"
	if want := []string{"detail refresh=false", diff, diff, diff, diff}; !slices.Equal(github.asked, want) {
		t.Errorf("asked %q, want %q", github.asked, want)
	}

	for name, change := range map[string]func(*v1.GetPullRequestDiffResponse){
		"another patch":     func(p *v1.GetPullRequestDiffResponse) { p.Diff = "y" + p.Diff[1:] },
		"a shorter patch":   func(p *v1.GetPullRequestDiffResponse) { p.Diff = "x" },
		"another base":      func(p *v1.GetPullRequestDiffResponse) { p.BaseSha = strings.Repeat("d", 40) },
		"another head":      func(p *v1.GetPullRequestDiffResponse) { p.HeadSha = strings.Repeat("e", 40) },
		"all of the patch":  func(p *v1.GetPullRequestDiffResponse) { p.Truncated = false },
		"an empty patch":    func(p *v1.GetPullRequestDiffResponse) { p.Diff = "" },
		"a patch of no one": func(p *v1.GetPullRequestDiffResponse) { proto.Reset(p) },
	} {
		before := github.patch
		github.patch = proto.CloneOf(before)
		change(github.patch)
		if _, err := read(next, revision); plugin.ReadErrorCode(err) != pageapi.Changed {
			t.Errorf("%s: %v", name, err)
		}
		github.patch = before
	}
	if _, err := read(len(github.patch.Diff)+1, revision); plugin.ReadErrorCode(err) != pageapi.Invalid {
		t.Errorf("past the end: %v", err)
	}
	github.head = strings.Repeat("e", 40)
	if _, err := read(0, ""); plugin.ReadErrorCode(err) != pageapi.Changed {
		t.Errorf("a pull request with another head: %v", err)
	}
}

// The base can move while the head stays. Neither a read nor what was prefetched for it then
// answers with the patch of the other base, and the patch of two named commits is still kept.
func TestDiffOfAMovedBase(t *testing.T) {
	baseC, baseD := strings.Repeat("c", 40), strings.Repeat("d", 40)
	patchOf := func(base string) *v1.GetPullRequestDiffResponse {
		return &v1.GetPullRequestDiffResponse{HeadSha: head, BaseSha: base, Diff: "patch on " + base[:1]}
	}
	at := func(more string) string { return `{"repo":"o/r","number":7,"head":"` + head + `"` + more + `}` }
	onC, onD := at(`,"base":"`+strings.ToUpper(baseC)+`"`), at(`,"base":"`+baseD+`"`)
	for name, tc := range map[string]struct {
		prefetched, read string
		moves            bool
		want             string // the patch, or the error's code
		asks             bool   // the read asks the store
	}{
		"the head alone":                       {at(""), at(""), true, "patch on d", true},
		"the old base, then the new one":       {onC, onD, true, "patch on d", true},
		"the old base, then the head alone":    {onC, at(""), true, "patch on d", true},
		"the head alone, then the old base":    {at(""), onC, true, "changed", true},
		"both commits, and nothing moves":      {onC, at(`,"base":"` + baseC + `"`), false, "patch on c", false},
		"the head alone, and nothing moves":    {at(""), at(""), false, "patch on c", true},
		"the new base before the app knows it": {onD, onD, true, "patch on d", true},
	} {
		t.Run(name, func(t *testing.T) {
			github := &diffGitHub{head: head, patch: patchOf(baseC)}
			d := deps()
			d.Gh = github
			m := manager(t, d)
			err := m.PrefetchArtifactResource(t.Context(), "diff.get", tc.prefetched)
			if (err != nil) != (tc.prefetched == onD) {
				t.Fatal(err)
			}
			if tc.moves {
				github.patch = patchOf(baseD)
			}
			before := len(github.asked)
			got := m.ReadArtifactResource(t.Context(), "diff.get", tc.read)
			var part diffPart
			if got.Err == nil {
				part = partOf(t, got.Data)
			}
			if said := cmp.Or(patchText(part), string(plugin.ReadErrorCode(got.Err))); said != tc.want || len(github.asked) > before != tc.asks {
				t.Errorf("read %q (%v) after asking %q, want %q", said, got.Err, github.asked[before:], tc.want)
			}
		})
	}

	// The pull request and its patch are two answers, so each is held to the base.
	github := &diffGitHub{head: head, base: baseC, patch: patchOf(baseD)}
	d := deps()
	d.Gh = github
	m := manager(t, d)
	for _, raw := range []string{onC, onD, at(`,"after":"1.0.` + strings.Repeat("f", 64) + `","base":"` + baseC + `"`)} {
		if got := m.ReadArtifactResource(t.Context(), "diff.get", raw); plugin.ReadErrorCode(got.Err) != pageapi.Changed || !strings.Contains(got.Err.Error(), "base changed") {
			t.Errorf("%s: %s %v", raw, got.Data, got.Err)
		}
	}
}

// A pull request's diff lists its files as a checkout's does, with their totals on every page.
// The pages go on through both the patch and the list, and a page of long names holds fewer.
func TestPullRequestFiles(t *testing.T) {
	var patch strings.Builder
	long := strings.Repeat("n", 4000)
	for i := range 300 {
		fmt.Fprintf(&patch, "diff --git a/%[1]s%03[2]d b/%[1]s%03[2]d\n--- a/%[1]s%03[2]d\n+++ b/%[1]s%03[2]d\n@@ -1 +1,2 @@\n-a\n+b\n+c\n", long, i)
	}
	for _, tc := range []struct{ name, patch string }{{"long names", patch.String()}, {"many files", strings.Repeat("diff --git a/f b/f\nnew file mode 100644\n", 2500)}} {
		t.Run(tc.name, func(t *testing.T) {
			github := &diffGitHub{head: head, patch: &v1.GetPullRequestDiffResponse{HeadSha: head, BaseSha: strings.Repeat("c", 40), Diff: tc.patch}}
			d := deps()
			d.Gh = github
			m := manager(t, d)
			var whole strings.Builder
			var items []pageapi.ComparedFile
			after, pages := "", 0
			for {
				args := `{"repo":"o/r","number":7` + map[bool]string{true: `,"after":"` + after + `"`}[after != ""] + `}`
				got := m.ReadArtifactResource(t.Context(), "diff.get", args)
				var v pageapi.Differences
				if got.Err != nil || json.Unmarshal(got.Data, &v) != nil {
					t.Fatalf("page %d: %.300s %v", pages, got.Data, got.Err)
				}
				pages++
				whole.WriteString(patchText(diffPart{FileContents: v.Patch.FileContents}))
				items = append(items, v.Items...)
				if len(got.Data) > plugin.MaxReadBytes || v.Head.Commit != head || v.Head.Ref != "" || len(v.Items) > 2000 {
					t.Fatalf("page %d: %d bytes, head %+v, %d files", pages, len(got.Data), v.Head, len(v.Items))
				}
				if want := strings.Count(tc.patch, "diff --git"); v.Totals.Files != want {
					t.Fatalf("page %d: totals %+v, want %d files", pages, v.Totals, want)
				}
				if !v.More {
					break
				}
				after = v.Next
			}
			if whole.String() != tc.patch || len(items) != strings.Count(tc.patch, "diff --git") || pages < 2 {
				t.Fatalf("%d pages, %d files, the patch whole: %t", pages, len(items), whole.String() == tc.patch)
			}
			f := items[len(items)-1]
			if f.HeadEtag != head || f.BaseEtag != "" || tc.name == "long names" && (f.Path != long+"299" || f.Added != 2 || f.Deleted != 1) {
				t.Errorf("the last file: %+v", f)
			}
		})
	}
}

// Without a head, a pull request's diff is of the head it has now, and a watch follows it.
func TestDiffGetFollowsAPullRequest(t *testing.T) {
	github := &diffGitHub{head: head, patch: &v1.GetPullRequestDiffResponse{HeadSha: head, Diff: "diff --git a/a b/a\n"}}
	d := deps()
	d.Gh = github
	m := manager(t, d)
	ch, err := m.WatchData(t.Context(), plugin.DataCall{Resource: "diff.get", Args: `{"repo":"o/r","number":7}`})
	if err != nil {
		t.Fatal(err)
	}
	next := func() pageapi.Differences {
		t.Helper()
		select {
		case res := <-ch:
			var v pageapi.Differences
			if res.Err != nil || json.Unmarshal(res.Data, &v) != nil {
				t.Fatalf("%s %v", res.Data, res.Err)
			}
			return v
		case <-time.After(10 * time.Second):
			t.Fatal("no new value")
		}
		return pageapi.Differences{}
	}
	if v := next(); v.Head.Commit != head || len(v.Items) != 1 || v.Items[0].Path != "a" {
		t.Fatalf("at first: %+v", v)
	}
	moved := strings.Repeat("e", 40)
	github.head, github.patch = moved, &v1.GetPullRequestDiffResponse{HeadSha: moved, Diff: "diff --git a/b b/b\n"}
	bus.Publish(d.Bus, gh.PullRequestUpdated{Slug: "o/r", Number: 7})
	if v := next(); v.Head.Commit != moved || len(v.Items) != 1 || v.Items[0].Path != "b" {
		t.Fatalf("after a push: %+v", v)
	}
}

// thread.list asks for what the command of its name asks for, with the same default.
func TestThreadListFilter(t *testing.T) {
	d, asked := threadDeps(), &selections{}
	// Two that a list names, which no other list here has.
	d.store.Put(thread.Thread{ID: "s-000000000001", ArchivedAt: time.Now()})
	d.store.Put(thread.Thread{ID: "s-000000000002", ArchivedAt: time.Now()})
	asked.ThreadStore = d.store
	d.Threads = pageop.NewThreads(asked, api.ThreadMessages())
	m := manager(t, d.Deps)
	yes, no := true, false
	for raw, want := range map[string]thread.ListOptions{
		`{}`: {Limit: 50},
		// A page's "All".
		`{"status":"","state":"","project":"","workspace":"","archived":"","resident":"","labels":[],"thread":[],"createdBy":""}`: {Limit: 50, Labels: []string{}},
		`{"archived":"include","status":"attention","state":"closing","project":" p-1 ","workspace":" w-1 ","labels":["a","b"],"sidebar":false,"limit":3}`: {
			IncludeArchived: true, Status: thread.StatusNeedsAttention, State: thread.StateClosing,
			Project: "p-1", Workspace: "w-1", Labels: []string{"a", "b"}, Sidebar: &no, Limit: 3,
		},
		`{"thread":["s-000000000001","s-000000000002"],"archived":"only","snoozed":false,"pinned":true,"sidebar":true,"createdBy":" user ","descendantsOf":" s-3 ","plugin":"*","resident":"include"}`: {
			IDs: []string{"s-000000000001", "s-000000000002"}, OnlyArchived: true, Snoozed: &no, Pinned: &yes, Sidebar: &yes, CreatedBy: thread.CreatedByUser, DescendantsOf: "s-3",
			Owner: "plugin:", IncludeResident: true, Limit: 50,
		},
		`{"plugin":"ci"}`:     {Owner: "plugin:ci", Limit: 50},
		`{"resident":"only"}`: {OnlyResident: true, Limit: 50},
	} {
		if got := m.ReadArtifactResource(t.Context(), "thread.list", raw); got.Err != nil || string(got.Data) != `{"items":[],"more":false,"total":0,"depths":[],"pending":[]}` {
			t.Errorf("%s: %s %v", raw, got.Data, got.Err)
		}
		if !reflect.DeepEqual(asked.last, want) {
			t.Errorf("%s asked for %+v, want %+v", raw, asked.last, want)
		}
	}
}

// selections keeps the last options it was asked with.
type selections struct {
	pageop.ThreadStore
	last thread.ListOptions
}

func (s *selections) Select(ctx context.Context, o thread.ListOptions) (thread.Selection, error) {
	s.last = o
	return s.ThreadStore.Select(ctx, o)
}

// A page filters threads by the words that it gets, and the store's filter knows each of them.
func TestThreadStates(t *testing.T) {
	for _, w := range pageapi.ThreadStatus("").Values() {
		if got := publicvalue.Of(command.ThreadListStatus(w)); got != w {
			t.Errorf("threads of status %s are asked for as %q", w, got)
		}
	}
	for _, w := range pageapi.ThreadState("").Values() {
		if got := publicvalue.Of(command.ThreadListState(w)); got != w {
			t.Errorf("threads of state %s are asked for as %q", w, got)
		}
	}
}

// thread.list also takes the end of an id, if it is that of one thread.
func TestThreadListID(t *testing.T) {
	d := threadDeps()
	for _, id := range []string{"s-00000001abcd", "s-00000002abcd", "s-000000003def"} {
		d.store.Put(thread.Thread{ID: id})
	}
	m := manager(t, d.Deps)
	for id, want := range map[string]struct {
		id   string
		code pageapi.ErrorCode
	}{
		"s-000000003def":   {"s-000000003def", ""},
		" s-000000003def ": {"s-000000003def", ""},
		"3def":             {"s-000000003def", ""},
		"abcd":             {"", pageapi.Invalid},
		"s-000000009999":   {"", pageapi.NotFound},
	} {
		raw, _ := json.Marshal(map[string][]string{"thread": {id}})
		got := m.ReadArtifactResource(t.Context(), "thread.list", string(raw))
		var given struct{ Items []struct{ ID string } }
		_ = json.Unmarshal(got.Data, &given)
		gotID := ""
		if len(given.Items) == 1 {
			gotID = given.Items[0].ID
		}
		if gotID != want.id || got.Err != nil && plugin.ReadErrorCode(got.Err) != want.code || (got.Err == nil) != (want.code == "") {
			t.Errorf("%q: %s %v, want %+v", id, got.Data, got.Err, want)
		}
	}
}

// Every declared field of a thread is filled from the app's message of it.
func TestThreadSummaryHasAllThatIsDeclared(t *testing.T) {
	full := &v1.Thread{}
	fields := full.ProtoReflect().Descriptor().Fields()
	for i := range fields.Len() {
		f := fields.Get(i)
		if f.IsList() {
			full.ProtoReflect().Mutable(f).List().Append(something(f, full.ProtoReflect().Mutable(f).List().NewElement()))
		} else {
			full.ProtoReflect().Set(f, something(f, full.ProtoReflect().NewField(f)))
		}
	}
	// The texts that are one of a few.
	full.DisconnectReason, full.SnoozeEvent.Kind, full.SnoozeEvent.Condition, full.Needs = "daemon stopped", "plugin", "fired", "question"
	raw, err := plugin.EncodeResult(pageop.ThreadSummary(full), "a thread")
	if err != nil {
		t.Fatal(err)
	}
	var given map[string]json.RawMessage
	if err := json.Unmarshal(raw, &given); err != nil {
		t.Fatal(err)
	}
	for f := range reflect.TypeFor[pageapi.ThreadSummary]().Fields() {
		// removedAt is a removed thread's, which has a message of its own (publicrecord.Removed).
		if name, _, _ := strings.Cut(f.Tag.Get("json"), ","); given[name] == nil && name != "removedAt" {
			t.Errorf("%s is declared and never given", name)
		}
	}
}

// something is a value of f that JSON does not leave out.
func something(f protoreflect.FieldDescriptor, zero protoreflect.Value) protoreflect.Value {
	switch f.Kind() {
	case protoreflect.StringKind:
		return protoreflect.ValueOfString("something")
	case protoreflect.BoolKind:
		return protoreflect.ValueOfBool(true)
	case protoreflect.Int32Kind:
		return protoreflect.ValueOfInt32(1)
	case protoreflect.Int64Kind:
		return protoreflect.ValueOfInt64(1)
	case protoreflect.DoubleKind:
		return protoreflect.ValueOfFloat64(1)
	case protoreflect.EnumKind:
		return protoreflect.ValueOfEnum(1)
	case protoreflect.MessageKind:
		for i := range zero.Message().Descriptor().Fields().Len() {
			if f := zero.Message().Descriptor().Fields().Get(i); f.Kind() != protoreflect.MessageKind && !f.IsList() {
				zero.Message().Set(f, something(f, zero))
			}
		}
	}
	return zero
}

// A page finds the threads of a checkout by their checkouts: those of every project, also of
// a thread that runs in its workspace's folder, and only those that are known.
func TestThreadCheckouts(t *testing.T) {
	at := func(project, path string) *v1.ThreadCheckoutPath {
		return &v1.ThreadCheckoutPath{ProjectId: project, Path: path}
	}
	got, err := plugin.EncodeResult(pageop.ThreadListResult([]*v1.Thread{
		{Id: "one", ProjectId: "p", ProjectIds: []string{"p"}, WorktreePath: "/p", CheckoutPaths: []*v1.ThreadCheckoutPath{at("p", "/p")}},
		{Id: "workspace", ProjectIds: []string{"p", "q"}, WorktreePath: "/ws", CheckoutPaths: []*v1.ThreadCheckoutPath{at("p", "/p"), at("q", "/q")}},
		{Id: "unknown", ProjectId: "q", ProjectIds: []string{"p", "q"}, WorktreePath: "/q", CheckoutPaths: []*v1.ThreadCheckoutPath{at("p", ""), at("q", "/q")}},
		{Id: "new", ProjectId: "p", ProjectIds: []string{"p"}, CheckoutPaths: []*v1.ThreadCheckoutPath{at("p", "")}},
		{Id: "home", WorktreePath: "/home"},
	}), "threads")
	const none = `"linkedPullRequests":[],"labels":[]}`
	want := `{"items":[` +
		`{"id":"one","projectId":"p","projectIds":["p"],"worktreePath":"/p","checkouts":[{"projectId":"p","path":"/p"}],` + none + `,` +
		`{"id":"workspace","projectIds":["p","q"],"worktreePath":"/ws","checkouts":[{"projectId":"p","path":"/p"},{"projectId":"q","path":"/q"}],` + none + `,` +
		`{"id":"unknown","projectId":"q","projectIds":["p","q"],"worktreePath":"/q","checkouts":[{"projectId":"q","path":"/q"}],` + none + `,` +
		`{"id":"new","projectId":"p","projectIds":["p"],"checkouts":[],` + none + `,` +
		`{"id":"home","projectIds":[],"worktreePath":"/home","checkouts":[],` + none + `],"more":false,"total":5,"depths":[],"pending":[]}`
	if string(got) != want || err != nil {
		t.Errorf("got  %s %v\nwant %s", got, err, want)
	}
}

// diffPart is a part of a pull request's patch as diff.get gives it.
type diffPart struct {
	Etag, HeadSHA, BaseSHA string
	Truncated              bool
	Size, Next             int
	pageapi.FileContents
}

func partOf(t *testing.T, data []byte) diffPart {
	t.Helper()
	var v pageapi.Differences
	if err := json.Unmarshal(data, &v); err != nil || v.Patch == nil {
		t.Fatalf("%.200s: %v", data, err)
	}
	next := 0
	if at, _, ok := strings.Cut(v.Next, "."); ok {
		next, _ = strconv.Atoi(at)
	}
	return diffPart{Etag: v.Etag, HeadSHA: v.Head.Commit, BaseSHA: v.Base.Commit, Truncated: v.Patch.Truncated,
		Size: v.Patch.Size, Next: next, FileContents: v.Patch.FileContents}
}

// patchText is what a part of a patch has, as text or as bytes.
func patchText(p diffPart) string {
	if p.Text != nil {
		return *p.Text
	}
	return string(p.Contents)
}
