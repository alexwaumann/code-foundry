package pageop_test

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"testing"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protoreflect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/publicvalue"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

const head = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

// What the types cannot say about the arguments. None of it reaches what would be read.
func TestWrongArguments(t *testing.T) {
	m := manager(t, deps())
	revision := strings.Repeat("f", 64)
	at := func(rest string) string { return `{"repo":"o/r","number":7,"headSha":"` + head + `"` + rest + `}` }
	for op, args := range map[string][]string{
		"pr.viewer":    {`{"repo":"o/r"}`},
		"pr.dashboard": {`{"projects":"yes"}`},
		"pr.detail":    {`{}`, `{"repo":"nowhere","number":7}`, `{"repo":"o/r","number":0}`, `{"repo":"o/r","number":-1}`, `{"repo":"o/r","number":1.5}`, `{"repo":"a/..","number":1}`},
		"pr.reviewers": {`{"repo":"o/r"}`, `{"repo":"o/r","number":7,"query":"` + strings.Repeat("a", 257) + `"}`},
		"pr.diff": {
			`{"repo":"o/r","number":7}`, `{"repo":"o/r","number":7,"headSha":"HEAD"}`, at(`,"path":"x"`), at(`,"baseSha":"main"`), at(`,"baseSha":"abc1234"`),
			at(`,"offset":-1`), at(`,"offset":1`), at(`,"offset":4194304,"etag":"` + revision + `"`), at(`,"etag":"` + revision + `"`), at(`,"offset":1,"etag":"x"`),
		},
		"pr.file": {
			at(``), at(`,"path":""`), at(`,"path":"/absolute"`), at(`,"path":"../escape"`), at(`,"path":"a/../b"`), at(`,"path":"."`),
			`{"repo":"o/r","number":7,"headSha":"HEAD","path":"a"}`,
		},
		"pr.image": {
			`{"repo":"o/r","number":7}`, `{"repo":"o/r","number":0,"url":"` + "https://github.com/user-attachments/assets/photo" + `"}`,
			`{"repo":"o/r","number":7,"url":"https://github.com/other"}`, `{"repo":"o/r","number":7,"url":"https://example.com/img"}`,
			`{"repo":"o/r","number":7,"url":"file:///tmp/test"}`, `{"repo":"o/r","number":7,"url":"https://user@avatars.githubusercontent.com/user"}`,
			`{"repo":"o/r","number":7,"url":"http://raw.githubusercontent.com/i"}`, `{"repo":"o/r","number":7,"url":"` + "https://github.com/user-attachments/assets/photo" + `/../../x"}`,
			`{"repo":"o/r","number":7,"url":"https://raw.githubusercontent.com/` + strings.Repeat("a", 4096) + `"}`,
		},
		// A trusted file has no thread of its own.
		"pr.checks": {
			`{}`, `{"thread":"s-1"}`, `{"repo":"o/r"}`, `{"number":7}`, `{"repo":"a/..","number":1}`, `{"repo":"o/r","number":0}`,
			`{"repo":"o/r","number":0}`,
		},
		"thread.list":     {`{"every":true}`, `{"all":"yes"}`, `{"archived":"false"}`, `{"limit":1.2}`, `{"limit":0}`, `{"limit":-1}`, `{"status":"asleep"}`, `{"state":"busy"}`},
		"thread.get":      {`{}`, `{"id":""}`, `{"id":"  "}`, `{"id":123}`},
		"project.list":    {`{"group":"all"}`},
		"workspace.list":  {`{"id":"w-1"}`},
		"project.get":     {`{}`, `{"id":""}`},
		"workspace.get":   {`{}`, `{"id":""}`},
		"git.worktree":    {`{"project":"p"}`, `{"project":"p","worktree":""}`},
		"project.inspect": {`{}`, `{"path":""}`},
		"pr.get":          {`{}`, `{"repo":"nowhere","number":7}`, `{"repo":"o/r","number":0}`},
		"repo.activity":   {`{}`, `{"repo":"nowhere"}`},
		"repo.get":        {`{}`, `{"repo":"nowhere"}`, `{"repo":"a/.."}`},
		"repo.search":     {`{}`, `{"query":" "}`, `{"query":"` + strings.Repeat("a", 257) + `"}`},

		"action.get":           {`{}`, `{"id":""}`},
		"action.last":          {`{}`, `{"thread":"t"}`, `{"project":""}`},
		"action.run.get":       {`{"id":""}`},
		"action.run.output":    {`{"id":""}`, `{"id":"r","limit":0}`, `{"id":"r","before":0}`},
		"terminal.get":         {`{"id":""}`},
		"terminal.text":        {`{"id":""}`, `{"id":"t","rows":0}`, `{"id":"t","before":0}`},
		"git.operation.get":    {`{"id":""}`},
		"git.operation.output": {`{"id":""}`},
		"editor.icon":          {`{}`, `{"bundleId":""}`},

		"settings.get":       {`{"keys":"theme"}`, `{"keys":[""]}`, `{"keys":["theme"," "]}`},
		"settings.schema":    {`{"keys":[" "]}`},
		"backdrop.read":      {`{}`, `{"name":"a.png","offset":-1}`},
		"theme.get":          {`{}`, `{"id":"../x"}`},
		"theme.check":        {`{"id":""}`},
		"notification.list":  {`{"closed":true}`, `{"closed":-1}`, `{"closed":501}`},
		"notification.get":   {`{}`, `{"id":" "}`},
		"skill.search":       {`{"limit":0}`, `{"limit":501}`, `{"after":"50"}`, `{"after":"0.x"}`, `{"kind":"SKILL_KIND_PLUGIN"}`, `{"tier":"public"}`},
		"plugin.get":         {`{}`, `{"name":" "}`},
		"plugin.logs":        {`{}`, `{"name":"a","limit":0}`, `{"name":"a","limit":1001}`, `{"name":"a","before":0}`},
		"plugin.environment": {`{"plugin":"a"}`},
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
	codefoundryv1connect.UnimplementedGhServiceHandler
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
	type result = pageapi.DiffPart
	read := func(offset int, revision string) (out result, err error) {
		args := map[string]any{"repo": "O/R", "number": 7, "headSha": strings.ToUpper(head), "offset": offset}
		if offset > 0 {
			args["etag"] = revision
		}
		raw, _ := json.Marshal(args)
		got := m.ReadArtifactResource(t.Context(), "pr.diff", string(raw))
		if got.Err == nil {
			if err := json.Unmarshal(got.Data, &out); err != nil {
				t.Fatal(err)
			}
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
	at := func(more string) string { return `{"repo":"o/r","number":7,"headSha":"` + head + `"` + more + `}` }
	onC, onD := at(`,"baseSha":"`+strings.ToUpper(baseC)+`"`), at(`,"offset":0,"baseSha":"`+baseD+`"`)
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
		"both commits, and nothing moves":      {onC, at(`,"baseSha":"` + baseC + `"`), false, "patch on c", false},
		"the head alone, and nothing moves":    {at(""), at(""), false, "patch on c", true},
		"the new base before the app knows it": {onD, onD, true, "patch on d", true},
	} {
		t.Run(name, func(t *testing.T) {
			github := &diffGitHub{head: head, patch: patchOf(baseC)}
			d := deps()
			d.Gh = github
			m := manager(t, d)
			err := m.PrefetchArtifactResource(t.Context(), "pr.diff", tc.prefetched)
			if (err != nil) != (tc.prefetched == onD) {
				t.Fatal(err)
			}
			if tc.moves {
				github.patch = patchOf(baseD)
			}
			before := len(github.asked)
			got := m.ReadArtifactResource(t.Context(), "pr.diff", tc.read)
			var part pageapi.DiffPart
			if got.Err == nil {
				if err := json.Unmarshal(got.Data, &part); err != nil {
					t.Fatal(err)
				}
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
	for _, raw := range []string{onC, onD, at(`,"offset":1,"etag":"` + strings.Repeat("f", 64) + `","baseSha":"` + baseC + `"`)} {
		if got := m.ReadArtifactResource(t.Context(), "pr.diff", raw); plugin.ReadErrorCode(got.Err) != pageapi.Changed || !strings.Contains(got.Err.Error(), "base changed") {
			t.Errorf("%s: %s %v", raw, got.Data, got.Err)
		}
	}
}

// thread.list asks for what the command of its name asks for, with the same default.
func TestThreadListFilter(t *testing.T) {
	d, asked := threadDeps(), &selections{}
	asked.ThreadStore = d.store
	d.Threads = pageop.NewThreads(asked, api.ThreadMessages())
	m := manager(t, d.Deps)
	yes, no := true, false
	for raw, want := range map[string]thread.ListOptions{
		`{}`: {Limit: 50},
		// A page's "All".
		`{"status":"","state":"","project":"","workspace":"","archived":"","resident":"","labels":[],"ids":[],"createdBy":""}`: {Limit: 50, IDs: []string{}, Labels: []string{}},
		`{"archived":"include","status":"attention","state":"closing","project":" p-1 ","workspace":" w-1 ","labels":["a","b"],"sidebar":false,"limit":3}`: {
			IncludeArchived: true, Status: thread.StatusNeedsAttention, State: thread.StateClosing,
			Project: "p-1", Workspace: "w-1", Labels: []string{"a", "b"}, Sidebar: &no, Limit: 3,
		},
		`{"ids":["s-1","s-2"],"archived":"only","snoozed":false,"pinned":true,"sidebar":true,"createdBy":" user ","descendantsOf":" s-3 ","plugin":"*","resident":"include"}`: {
			IDs: []string{"s-1", "s-2"}, OnlyArchived: true, Snoozed: &no, Pinned: &yes, Sidebar: &yes, CreatedBy: thread.CreatedByUser, DescendantsOf: "s-3",
			Owner: "plugin:", IncludeResident: true, Limit: 50,
		},
		`{"plugin":"ci"}`:     {Owner: "plugin:ci", Limit: 50},
		`{"resident":"only"}`: {OnlyResident: true, Limit: 50},
	} {
		if got := m.ReadArtifactResource(t.Context(), "thread.list", raw); got.Err != nil || string(got.Data) != `{"items":[],"more":false,"total":0,"depths":[]}` {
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

// thread.get also takes the end of an id, if it is that of one thread.
func TestThreadGetID(t *testing.T) {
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
		raw, _ := json.Marshal(map[string]string{"id": id})
		got := m.ReadArtifactResource(t.Context(), "thread.get", string(raw))
		var given struct{ ID string }
		_ = json.Unmarshal(got.Data, &given)
		if given.ID != want.id || got.Err != nil && plugin.ReadErrorCode(got.Err) != want.code || (got.Err == nil) != (want.code == "") {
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
	full.DisconnectReason, full.SnoozeEvent.Kind, full.SnoozeEvent.Condition = "daemon stopped", "plugin", "fired"
	raw, err := plugin.EncodeResult(pageop.ThreadSummary(full), "a thread")
	if err != nil {
		t.Fatal(err)
	}
	var given map[string]json.RawMessage
	if err := json.Unmarshal(raw, &given); err != nil {
		t.Fatal(err)
	}
	for f := range reflect.TypeFor[pageapi.ThreadSummary]().Fields() {
		if name, _, _ := strings.Cut(f.Tag.Get("json"), ","); given[name] == nil {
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
		`{"id":"home","projectIds":[],"worktreePath":"/home","checkouts":[],` + none + `],"more":false,"total":5,"depths":[]}`
	if string(got) != want || err != nil {
		t.Errorf("got  %s %v\nwant %s", got, err, want)
	}
}

// patchText is what a part of a patch has, as text or as bytes.
func patchText(p pageapi.DiffPart) string {
	if p.Text != nil {
		return *p.Text
	}
	return string(p.Contents)
}
