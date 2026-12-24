package daemon

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/capability"
)

// Who a request is from is read from its token alone, and one of a Claude that the daemon
// started is never the user's. On the Unix socket, which lets in who can open it, a token only
// names a thread, and the window's says nothing.
func TestCallerByToken(t *testing.T) {
	caps, gone := capability.NewRegistry(nil), capability.NewRegistry(nil)
	search, revoke, err := caps.Issue(capability.Scope{Search: "q-1"}, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	defer revoke()
	var got capability.Caller
	var scope capability.Scope
	seen := http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		got = capability.CallerFromContext(r.Context())
		scope, _ = capability.FromContext(r.Context())
	})
	window, thread, agent := capability.Caller{Window: true}, capability.Caller{Agent: true, Thread: "s-1"}, capability.Caller{Agent: true}
	for _, tt := range []struct {
		name, token  string
		tcp          int
		onTCP, onUDS capability.Caller
		search       string
	}{
		{"the window's", "secret", http.StatusOK, window, capability.Caller{}, ""},
		{"a thread's", caps.ThreadToken("s-1"), http.StatusOK, thread, thread, ""},
		{"a thread's of a daemon that is gone", gone.ThreadToken("s-1"), http.StatusUnauthorized, capability.Caller{}, capability.Caller{}, ""},
		{"a Claude's of no thread", caps.ThreadToken(""), http.StatusOK, agent, agent, ""},
		{"a search's", search, http.StatusOK, agent, capability.Caller{}, "q-1"},
		{"none", "", http.StatusUnauthorized, capability.Caller{}, capability.Caller{}, ""},
	} {
		t.Run(tt.name, func(t *testing.T) {
			ask := func(h http.Handler) int {
				got, scope = capability.Caller{}, capability.Scope{}
				r := httptest.NewRequest(http.MethodPost, codefoundryv1connect.CommandServiceInvokeProcedure, nil)
				if tt.token != "" {
					r.Header.Set("Authorization", "Bearer "+tt.token)
				}
				w := httptest.NewRecorder()
				h.ServeHTTP(w, r)
				return w.Code
			}
			if code := ask(requireBearer("secret", caps, seen)); code != tt.tcp || got != tt.onTCP || scope.Search != tt.search {
				t.Errorf("loopback: %d, %+v, search %q; want %d, %+v, %q", code, got, scope.Search, tt.tcp, tt.onTCP, tt.search)
			}
			if code := ask(nameThread(caps, seen)); code != http.StatusOK || got != tt.onUDS || scope.Search != "" {
				t.Errorf("socket: %d, %+v, search %q; want 200, %+v", code, got, scope.Search, tt.onUDS)
			}
		})
	}
}
