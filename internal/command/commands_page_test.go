package command_test

import (
	"context"
	"errors"
	"reflect"
	"slices"
	"testing"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/page"
	"github.com/alexwaumann/code-foundry/internal/store/page/pagetest"
)

func pageRegistry(t *testing.T, b command.PageBackend) *command.Registry {
	t.Helper()
	reg := newRegistry()
	if err := command.RegisterPage(reg, b); err != nil {
		t.Fatal(err)
	}
	return reg
}

// page.get says whether a page is trusted, its saved keys and who owns it, to any caller.
func TestPageGet(t *testing.T) {
	b := &pagetest.Backend{Pages: map[string]page.Access{
		"/h/made.html": {Path: "/h/made.html", Trusted: true, ArtifactID: "abc", TrustRevision: "r", Owner: "t-1", Owners: []page.Owner{{Thread: "t-1", How: page.Written}},
			Credentials: []page.SavedCredential{{Key: "api"}, {Key: "token", Service: "https://api.test"}}},
		"/h/mine.html": {Path: "/h/mine.html", Trusted: true, TrustedByUser: true},
		"/h/many.html": {Path: "/h/many.html", Owner: "t-2", PagesThread: "t-2",
			Owners: []page.Owner{{Thread: "t-2", How: page.PagesDirectory}, {Thread: "t-1", How: page.Shown}}},
		"/h/new.html": {Path: "/h/new.html", TrustHistory: "restore"},
	}}
	reg := pageRegistry(t, b)
	for path, tt := range map[string]struct {
		want command.PageView
		msg  string
	}{
		"/h/made.html": {command.PageView{Trusted: true, ArtifactID: "abc", ETag: "r", Owners: owners("t-1", "written"),
			Credentials: []command.PageCredentialView{{Key: "api"}, {Key: "token", Service: "https://api.test"}}},
			"Trusted, created in Code Foundry: it may use Code Foundry\nowner: thread t-1 (it wrote the page)\nsaved key: api\nsaved key: token (only for https://api.test)"},
		"/h/mine.html": {command.PageView{Trusted: true, TrustedByUser: true, Owners: owners()}, "Trusted by you: it may use Code Foundry\nowner: none"},
		"/h/many.html": {command.PageView{Owners: owners("t-2", "pages-directory", "t-1", "shown")},
			"Not trusted: shown in a sandbox, without Code Foundry\nowners: thread t-2 (its pages directory), thread t-1 (it showed the page): a view of one of them acts for that thread, any other for t-2"},
		"/h/new.html": {command.PageView{RestoresKeys: true, Owners: owners()}, "Not trusted: shown in a sandbox, without Code Foundry\nowner: none"},
	} {
		tt.want.Path = path
		if tt.want.Credentials == nil {
			tt.want.Credentials = []command.PageCredentialView{}
		}
		for _, uctx := range []command.Context{{ActiveView: "thread"}, {Origin: command.OriginCLI}, {Origin: command.OriginPage, ActiveThreadID: "t-1"}, {Origin: command.OriginUnknown}} {
			res, err := reg.Invoke(t.Context(), uctx, "page.get", map[string]string{"path": path})
			if err != nil {
				t.Fatal(err)
			}
			if got, _ := res.JSON.(command.PageView); !reflect.DeepEqual(got, tt.want) {
				t.Errorf("JSON = %+v, want %+v", got, tt.want)
			}
			if res.Message != path+"\n"+tt.msg {
				t.Errorf("message = %q, want %q", res.Message, tt.msg)
			}
		}
	}
}

// Only the user changes a page's trust, or says that it needs no update: not a page, a plugin, an
// agent or an unnamed caller.
func TestPageTrustCommand(t *testing.T) {
	args := map[string]string{"path": "/board.html", "etag": "seen", "action": "trust"}
	b := &pagetest.Backend{}
	r := pageRegistry(t, b)
	for _, tt := range []struct {
		caller  command.Context
		allowed bool
	}{
		{command.Context{Window: true, ActiveView: "file"}, true},
		{command.Context{Origin: command.OriginCLI}, true},
		{command.Context{Origin: command.OriginPage, ActiveView: "file"}, false},
		{command.Context{Origin: command.OriginPlugin, ActiveView: "file"}, false},
		{command.Context{Origin: command.OriginCLI, ActiveThreadID: "t-1"}, false},
		{command.Context{}.ByAgent("t-1"), false}, // with --context-thread=
		{command.Context{}.ByAgent(""), false},    // a Claude of no thread
		{command.Context{}, false},
	} {
		b.Pages = map[string]page.Access{"/board.html": {Path: "/board.html", TrustRevision: "seen"}}
		_, err := r.Invoke(t.Context(), tt.caller, "page.trust.set", args, command.Confirmed(true))
		if tt.allowed && err != nil || !tt.allowed && connect.CodeOf(err) != connect.CodePermissionDenied {
			t.Fatalf("%+v: %v", tt, err)
		}
		if b.Pages["/board.html"].Trusted != tt.allowed {
			t.Fatalf("%+v: %+v", tt, b.Pages)
		}
		b.Pages = map[string]page.Access{"/board.html": {Path: "/board.html", Trusted: true}}
		_, err = r.Invoke(t.Context(), tt.caller, "page.update.dismiss", map[string]string{"path": "/board.html"})
		if tt.caller.Window && err != nil || !tt.caller.Window && !errors.Is(err, command.ErrUnavailable) {
			t.Fatalf("dismiss, %+v: %v", tt, err)
		}
		if b.Pages["/board.html"].UpdateDismissed != tt.caller.Window {
			t.Fatalf("dismiss, %+v: %+v", tt, b.Pages)
		}
	}
	b.Pages = map[string]page.Access{"/board.html": {Path: "/board.html", TrustRevision: "seen"}}
	if _, err := r.Invoke(t.Context(), command.Context{Window: true, ActiveView: "file"}, "page.update.dismiss", map[string]string{"path": "/board.html"}); connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Fatalf("dismiss for an untrusted page: %v", err)
	}
	args["etag"] = "stale"
	if _, err := r.Invoke(t.Context(), command.Context{Window: true, ActiveView: "file"}, "page.trust.set", args); connect.CodeOf(err) != connect.CodeAborted {
		t.Fatalf("stale: %v", err)
	}
	args["etag"], args["action"] = "seen", "allow-bridge"
	if _, err := r.Invoke(t.Context(), command.Context{Window: true, ActiveView: "file"}, "page.trust.set", args); err == nil {
		t.Fatal("a third kind of trust")
	}
}

// owners are PageView owners from thread, source pairs.
func owners(pairs ...string) []command.PageOwnerView {
	out := []command.PageOwnerView{}
	for i := 0; i+1 < len(pairs); i += 2 {
		out = append(out, command.PageOwnerView{ThreadID: pairs[i], Source: command.PageOwnerSource(pairs[i+1])})
	}
	return out
}

func TestPageCommandErrors(t *testing.T) {
	ctx := context.Background()
	for _, tt := range []struct {
		err  error
		code connect.Code
	}{
		{page.ErrInvalidArgument, connect.CodeInvalidArgument},
		{page.ErrNotFound, connect.CodeNotFound},
		{page.ErrGuarded, connect.CodePermissionDenied},
	} {
		reg := pageRegistry(t, &pagetest.Backend{Err: tt.err})
		if _, err := reg.Invoke(ctx, command.Context{}, "page.get", map[string]string{"path": "/h/x.html"}); connect.CodeOf(err) != tt.code {
			t.Errorf("%v: %v, want %v", tt.err, err, tt.code)
		}
	}
	reg := pageRegistry(t, nil)
	if _, err := reg.Invoke(ctx, command.Context{}, "page.get", map[string]string{"path": "/h/x.html"}); connect.CodeOf(err) != connect.CodeUnimplemented {
		t.Errorf("no backend: %v", err)
	}
}

// view.open.page records the thread as the page's owner once the tab opens; a refused call
// records nothing.
func TestPanelPageRecordsTheOwner(t *testing.T) {
	type shown struct{ thread, path string }
	var got []shown
	d := panelDeps{windows: 1, files: &commandtest.Files{Files: []string{"/wt/p.html", "/wt/main.go"}},
		pageShown: func(_ context.Context, id, path string) { got = append(got, shown{id, path}) }}
	reg, _ := panelRegistryWith(t, &commandtest.Thread{Current: richThread()}, d)
	inThread := command.Context{ActiveThreadID: "s-aaaaaaaaaaa1"}
	if _, err := reg.Invoke(context.Background(), inThread, "view.open.page", map[string]string{"path": "/wt/p.html"}); err != nil {
		t.Fatal(err)
	}
	if _, err := reg.Invoke(context.Background(), inThread, "view.open.page", map[string]string{"path": "/wt/main.go"}); err == nil {
		t.Fatal("a .go file opened as a page")
	}
	if _, err := reg.Invoke(context.Background(), inThread, "view.open.page", map[string]string{"path": "/wt/gone.html"}); err == nil {
		t.Fatal("a missing page opened")
	}
	if want := []shown{{"s-aaaaaaaaaaa1", "/wt/p.html"}}; !slices.Equal(got, want) {
		t.Errorf("recorded %v, want %v", got, want)
	}
}
