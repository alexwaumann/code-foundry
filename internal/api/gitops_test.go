package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/desktop"
	"github.com/alexwaumann/code-foundry/internal/store/desktop/desktoptest"
	"github.com/alexwaumann/code-foundry/internal/store/gitops"
	"github.com/alexwaumann/code-foundry/internal/store/gitops/gitopstest"
	"github.com/alexwaumann/code-foundry/internal/store/operation"
	"github.com/alexwaumann/code-foundry/internal/store/operation/operationtest"
	"github.com/alexwaumann/code-foundry/internal/workflow/pr/prtest"
)

// newGitOpsFixture serves the stores and workflows behind GitOpsService. They share the part of the
// fakes that runs operations, so a test sets and reads either one's.
func newGitOpsFixture(t *testing.T) (*gitopstest.Fake, *desktoptest.Fake, codefoundryv1connect.GitOpsServiceClient) {
	t.Helper()
	j := operationtest.NewJournal(bus.New())
	fake, desk := gitopstest.New(j), desktoptest.New(j)
	desk.Fake = fake.Fake
	route := NewGitOps(fake, prtest.Fake{Fake: fake.Fake}, desk).Route()
	mux := http.NewServeMux()
	mux.Handle(route.Path, route.Handler)
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return fake, desk, codefoundryv1connect.NewGitOpsServiceClient(srv.Client(), srv.URL)
}

type gitOpResponse interface{ GetOp() *v1.GitOp }

func TestGitOpsRPCs(t *testing.T) {
	fake, _, c := newGitOpsFixture(t)
	fake.URL = "https://github.com/o/r/pull/1"
	ctx := context.Background()
	call := func(r gitOpResponse, err error) *v1.GitOp {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return r.GetOp()
	}
	unwrap := func(r any, err error) (gitOpResponse, error) {
		if err != nil {
			return nil, err
		}
		// connect.Response[T].Msg implements gitOpResponse.
		return r.(interface{ Any() any }).Any().(gitOpResponse), nil
	}
	tests := []struct {
		name string
		run  func() (gitOpResponse, error)
		call string
		kind v1.GitOpKind
	}{
		{"fetch", func() (gitOpResponse, error) {
			return unwrap(c.Fetch(ctx, connect.NewRequest(&v1.GitFetchRequest{WorktreePath: "/w"})))
		}, "Fetch /w", v1.GitOpKind_GIT_OP_KIND_FETCH},
		{"fetch a remote branch", func() (gitOpResponse, error) {
			return unwrap(c.Fetch(ctx, connect.NewRequest(&v1.GitFetchRequest{WorktreePath: "/w", Remote: "origin", Branch: "feat/x"})))
		}, `Fetch /w remote="origin" branch="feat/x"`, v1.GitOpKind_GIT_OP_KIND_FETCH},
		{"pull rebase", func() (gitOpResponse, error) {
			return unwrap(c.Pull(ctx, connect.NewRequest(&v1.GitPullRequest{WorktreePath: "/w", Rebase: true})))
		}, "Pull /w rebase=true", v1.GitOpKind_GIT_OP_KIND_PULL},
		{"push force", func() (gitOpResponse, error) {
			return unwrap(c.Push(ctx, connect.NewRequest(&v1.GitPushRequest{WorktreePath: "/w", ForceWithLease: true})))
		}, "Push /w force=true", v1.GitOpKind_GIT_OP_KIND_PUSH},
		{"create pr", func() (gitOpResponse, error) {
			return unwrap(c.CreatePullRequest(ctx, connect.NewRequest(&v1.CreatePullRequestRequest{WorktreePath: "/w", Title: "T", Body: "B", Draft: true, Base: "dev"})))
		}, `CreatePR /w title="T" body="B" draft=true base="dev"`, v1.GitOpKind_GIT_OP_KIND_PR_CREATE},
		{"open pr", func() (gitOpResponse, error) {
			return unwrap(c.OpenPullRequest(ctx, connect.NewRequest(&v1.OpenPullRequestRequest{WorktreePath: "/w"})))
		}, "OpenPR /w", v1.GitOpKind_GIT_OP_KIND_PR_OPEN},
		{"open editor", func() (gitOpResponse, error) {
			return unwrap(c.OpenEditor(ctx, connect.NewRequest(&v1.OpenEditorRequest{WorktreePath: "/w"})))
		}, "OpenEditor /w", v1.GitOpKind_GIT_OP_KIND_OPEN_EDITOR},
		{"reveal", func() (gitOpResponse, error) {
			return unwrap(c.Reveal(ctx, connect.NewRequest(&v1.RevealRequest{WorktreePath: "/w"})))
		}, "Reveal /w", v1.GitOpKind_GIT_OP_KIND_REVEAL},
		{"open a file in an editor", func() (gitOpResponse, error) {
			return unwrap(c.OpenEditor(ctx, connect.NewRequest(&v1.OpenEditorRequest{WorktreePath: "/w", File: "a.go", Line: 3, App: "dev.zed.Zed"})))
		}, "OpenEditor /w a.go:3 app=dev.zed.Zed", v1.GitOpKind_GIT_OP_KIND_OPEN_EDITOR},
		{"reveal a file", func() (gitOpResponse, error) {
			return unwrap(c.Reveal(ctx, connect.NewRequest(&v1.RevealRequest{WorktreePath: "/w", File: "a.go"})))
		}, "Reveal /w a.go", v1.GitOpKind_GIT_OP_KIND_REVEAL},
		{"open url", func() (gitOpResponse, error) {
			return unwrap(c.OpenUrl(ctx, connect.NewRequest(&v1.OpenUrlRequest{Url: "https://x.test"})))
		}, "OpenURL https://x.test", v1.GitOpKind_GIT_OP_KIND_OPEN_URL},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			op := call(tt.run())
			if op.GetKind() != tt.kind || op.GetState() != v1.GitOpState_GIT_OP_STATE_SUCCEEDED || op.GetUrl() != fake.URL || op.GetDurationMs() != 1000 || op.GetFinishedAt() == nil {
				t.Errorf("op = %v", op)
			}
			if last := fake.Calls[len(fake.Calls)-1]; last != tt.call {
				t.Errorf("store call = %q, want %q", last, tt.call)
			}
		})
	}

	// A failed op is a response, not an RPC error.
	fake.Fail = "rejected"
	op := call(unwrap(c.Push(ctx, connect.NewRequest(&v1.GitPushRequest{WorktreePath: "/w"}))))
	if op.GetState() != v1.GitOpState_GIT_OP_STATE_FAILED || op.GetSummary() != "rejected" {
		t.Errorf("failed op = %v", op)
	}
}

func TestGitOpsErrors(t *testing.T) {
	tests := []struct {
		err  error
		code connect.Code
	}{
		{fmt.Errorf("%w: bad path", operation.ErrInvalidArgument), connect.CodeInvalidArgument},
		{operation.ErrClosed, connect.CodeUnavailable},
		{fmt.Errorf("momentum: %w", gitops.ErrNoRemote), connect.CodeFailedPrecondition},
		{context.Canceled, connect.CodeCanceled},
		{errors.New("boom"), connect.CodeInternal},
	}
	for _, tt := range tests {
		fake, _, c := newGitOpsFixture(t)
		fake.Err = tt.err
		_, err := c.Fetch(context.Background(), connect.NewRequest(&v1.GitFetchRequest{WorktreePath: "/w"}))
		if connect.CodeOf(err) != tt.code {
			t.Errorf("%v: code = %v, want %v", tt.err, connect.CodeOf(err), tt.code)
		}
	}
}

// slowLaunch is a Launcher's runner whose commands end when the test says so.
type slowLaunch chan struct{}

func (r slowLaunch) Run(ctx context.Context, _ operation.Cmd) operation.Result {
	select {
	case <-r:
		return operation.Result{}
	case <-ctx.Done():
		return operation.Result{ExitCode: -1, Err: ctx.Err()}
	}
}

// numbered is an operation's ID without what tells one run of the app from another.
func numbered(id string) string { return "op-" + id[strings.LastIndex(id, "-")+1:] }

// The gitops source carries both stores' operations as one sequence. A client that
// leaves while a launch runs finds it running in its next snapshot, then sees it end.
func TestGitOpsEvents(t *testing.T) {
	b := bus.New()
	j := operationtest.NewJournal(b)
	git := gitopstest.New(j)
	ends := make(slowLaunch)
	desk := desktop.New(desktop.Options{Journal: j, Runner: ends})
	t.Cleanup(func() { _ = desk.Close() })
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	watch := func(ctx context.Context) func() string {
		s := watchSource(t, ctx, EventsDeps{Bus: b, Operations: j}, v1.EventSource_EVENT_SOURCE_GITOPS, (*v1.Event).GetGitops)
		return func() string {
			t.Helper()
			if !s.Receive() {
				t.Fatalf("stream ended: %v", s.Err())
			}
			describe := func(op *v1.GitOp) string {
				return strings.ToLower(numbered(op.GetId()) + " " + strings.TrimPrefix(op.GetKind().String(), "GIT_OP_KIND_") + " " + strings.TrimPrefix(op.GetState().String(), "GIT_OP_STATE_"))
			}
			switch ev := s.Msg().GetEvent().(type) {
			case *v1.GitOpsEvent_Snapshot:
				var ops []string
				for _, op := range ev.Snapshot.GetOps() {
					ops = append(ops, describe(op))
				}
				return "snapshot: " + strings.Join(ops, ", ")
			case *v1.GitOpsEvent_Queued:
				return describe(ev.Queued)
			case *v1.GitOpsEvent_Started:
				return describe(ev.Started)
			case *v1.GitOpsEvent_Finished:
				return describe(ev.Finished)
			default:
				t.Fatalf("event %T", ev)
				return ""
			}
		}
	}
	want := func(next func() string, evs ...string) {
		t.Helper()
		for _, w := range evs {
			if got := next(); got != w {
				t.Fatalf("got %q, want %q", got, w)
			}
		}
	}
	fetch := func() {
		t.Helper()
		if _, err := git.Fetch(ctx, gitops.FetchOptions{WorktreePath: "/w"}); err != nil {
			t.Fatal(err)
		}
	}
	dir := t.TempDir()
	reveal := func() { _, _ = desk.Reveal(context.Background(), desktop.OpenOptions{Dir: dir}) }

	fetch()
	firstCtx, leave := context.WithCancel(ctx)
	defer leave()
	first := watch(firstCtx)
	want(first, "snapshot: op-1 fetch succeeded")
	go reveal()
	want(first, "op-2 reveal running")
	go reveal()
	want(first, "op-3 reveal queued")
	fetch()
	want(first, "op-4 fetch running", "op-4 fetch succeeded")
	leave()

	again := watch(ctx)
	want(again, "snapshot: op-2 reveal running, op-3 reveal queued, op-4 fetch succeeded, op-1 fetch succeeded")
	ends <- struct{}{}
	want(again, "op-2 reveal succeeded", "op-3 reveal running")
	ends <- struct{}{}
	want(again, "op-3 reveal succeeded")
}

// operation.Kind and operation.State are converted to the proto enums by value.
func TestGitOpEnumsMatchProto(t *testing.T) {
	kinds := map[operation.Kind]string{
		operation.KindFetch: "FETCH", operation.KindPull: "PULL", operation.KindPush: "PUSH", operation.KindPRCreate: "PR_CREATE",
		operation.KindPROpen: "PR_OPEN", operation.KindOpenEditor: "OPEN_EDITOR", operation.KindReveal: "REVEAL", operation.KindOpenURL: "OPEN_URL",
	}
	if len(kinds) != len(v1.GitOpKind_name)-1 {
		t.Errorf("proto has %d kinds, test covers %d", len(v1.GitOpKind_name)-1, len(kinds))
	}
	for k, name := range kinds {
		if got := v1.GitOpKind(k).String(); got != "GIT_OP_KIND_"+name {
			t.Errorf("kind %d (%s) = %s", k, k, got)
		}
	}
	states := map[operation.State]string{operation.StateQueued: "QUEUED", operation.StateRunning: "RUNNING", operation.StateSucceeded: "SUCCEEDED", operation.StateFailed: "FAILED"}
	for st, name := range states {
		if got := v1.GitOpState(st).String(); !strings.HasSuffix(got, "_"+name) {
			t.Errorf("state %d = %s, want *_%s", st, got, name)
		}
	}
}

func TestGitOpsListAppIcons(t *testing.T) {
	finder, code := []byte("\x89PNG finder"), []byte("\x89PNG code")
	tests := []struct {
		name string
		ids  []string
		want []string // bundle ids returned, in order
	}{
		{name: "nothing asked"},
		{name: "request order, missing icons absent", ids: []string{"com.microsoft.VSCode", "dev.zed.Zed", "com.apple.finder"}, want: []string{"com.microsoft.VSCode", "com.apple.finder"}},
		{name: "an id asked twice comes back once", ids: []string{"com.apple.finder", "com.apple.finder"}, want: []string{"com.apple.finder"}},
		{name: "an empty icon is no icon", ids: []string{"com.example.empty"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			_, fake, c := newGitOpsFixture(t)
			fake.Icons = map[string][]byte{"com.apple.finder": finder, "com.microsoft.VSCode": code, "com.example.empty": {}}
			res, err := c.ListAppIcons(context.Background(), connect.NewRequest(&v1.ListAppIconsRequest{BundleIds: tt.ids}))
			if err != nil {
				t.Fatal(err)
			}
			var got []string
			for _, ic := range res.Msg.GetIcons() {
				got = append(got, ic.GetBundleId())
				if want := fake.Icons[ic.GetBundleId()]; string(ic.GetPng()) != string(want) {
					t.Errorf("%s png = %q, want %q", ic.GetBundleId(), ic.GetPng(), want)
				}
			}
			if strings.Join(got, ",") != strings.Join(tt.want, ",") {
				t.Errorf("icons = %v, want %v", got, tt.want)
			}
			if want := "AppIcons " + strings.Join(tt.ids, ","); len(fake.Calls) != 1 || fake.Calls[0] != want {
				t.Errorf("calls = %q, want %q", fake.Calls, want)
			}
		})
	}
}
