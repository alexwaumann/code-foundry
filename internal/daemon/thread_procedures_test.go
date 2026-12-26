package daemon

import (
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/reflect/protoregistry"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/capability"
)

// procedures are the paths of all RPCs of the daemon.
func procedures() (all []string) {
	protoregistry.GlobalFiles.RangeFilesByPackage("codefoundry.v1", func(f protoreflect.FileDescriptor) bool {
		for i := range f.Services().Len() {
			s := f.Services().Get(i)
			for j := range s.Methods().Len() {
				all = append(all, "/"+string(s.FullName())+"/"+string(s.Methods().Get(j).Name()))
			}
		}
		return true
	})
	return all
}

// A thread's token opens the procedures that the CLI needs and no other path, on the loopback
// listener and on the socket. The window's opens all, and so does the socket without a token.
func TestThreadTokenOpensWhatTheCLINeeds(t *testing.T) {
	caps := capability.NewRegistry(nil)
	served := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })
	loopback, socket := requireBearer("secret", caps, served), nameThread(caps, served)
	ask := func(h http.Handler, token, path string) (opened bool, body string) {
		r := httptest.NewRequest(http.MethodPost, path, strings.NewReader("{}"))
		r.Header.Set("Content-Type", "application/json")
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w.Code == http.StatusNoContent, w.Body.String()
	}
	all := procedures()
	// Fewer than this means the walk over the services broke, not that RPCs were removed: what
	// the window reads moves to names, and about 30 RPCs stay (docs/PLUGIN-INTERNAL.md).
	if len(all) < 25 {
		t.Fatalf("only %d procedures found", len(all))
	}
	for _, path := range append(all, "/", "/anything") {
		want := slices.Contains(capability.ThreadProcedures(), path)
		for _, id := range []string{"s-1", ""} {
			for name, h := range map[string]http.Handler{"loopback": loopback, "socket": socket} {
				opened, body := ask(h, caps.ThreadToken(id), path)
				if opened != want {
					t.Errorf("%s, thread %q, %s: opened %t, want %t", name, id, path, opened, want)
				}
				if !opened && (!strings.Contains(body, "permission_denied") || !strings.Contains(body, "code-foundry commands")) {
					t.Errorf("%s: %s does not say what to use instead", path, body)
				}
			}
		}
		if opened, _ := ask(loopback, "secret", path); !opened {
			t.Errorf("the window is refused %s", path)
		}
		if opened, _ := ask(socket, "", path); !opened {
			t.Errorf("the socket is refused %s", path)
		}
	}
	for _, path := range capability.ThreadProcedures() {
		if !slices.Contains(all, path) {
			t.Errorf("%s is no procedure", path)
		}
	}
	// Named one by one, so that putting one of them on the list is a decision: secrets, the
	// user's terminals, files and dictation, what a page or the window does, and what says in the
	// request who asks. PageService.Open is on it for plugin check, which opens a plugin's view:
	// its handler refuses a thread an HTML page (daemontest TestWhoOpensAPage).
	for _, path := range all {
		service, method, _ := strings.Cut(strings.TrimPrefix(path, "/codefoundry.v1."), "/")
		switch {
		case path == codefoundryv1connect.PageServiceOpenProcedure:
		case slices.Contains([]string{"PageService", "DataService", "DictationService", "UiService", "TerminalService", "FilesystemService", "EmberService", "ThreadService"}, service),
			service == "PluginService" && strings.HasSuffix(strings.TrimSuffix(method, "s"), "Secret"):
			if err := capability.AllowThread(path); err == nil {
				t.Errorf("a thread's token opens %s", path)
			}
		}
	}
}

// The refusal's words reach a Connect client, of a call and of a stream.
func TestThreadRefusalReachesTheClient(t *testing.T) {
	caps := capability.NewRegistry(nil)
	srv := httptest.NewServer(requireBearer("secret", caps, http.NotFoundHandler()))
	defer srv.Close()
	hc := &http.Client{Transport: bearer{caps.ThreadToken("s-1")}}
	const words = "a thread's credential does not open this procedure (%s): run a command instead"
	_, err := codefoundryv1connect.NewPageServiceClient(hc, srv.URL).Report(t.Context(), connect.NewRequest(&v1.ReportPageRequest{}))
	if connect.CodeOf(err) != connect.CodePermissionDenied || !strings.Contains(err.Error(), strings.Replace(words, "%s", "PageService/Report", 1)) {
		t.Errorf("a call: %v", err)
	}
	s, err := codefoundryv1connect.NewUiServiceClient(hc, srv.URL).WatchIntents(t.Context(), connect.NewRequest(&v1.WatchIntentsRequest{}))
	if err == nil {
		for s.Receive() {
		}
		err = s.Err()
	}
	if connect.CodeOf(err) != connect.CodePermissionDenied || !strings.Contains(err.Error(), strings.Replace(words, "%s", "UiService/WatchIntents", 1)) {
		t.Errorf("a stream: %v", err)
	}
}
