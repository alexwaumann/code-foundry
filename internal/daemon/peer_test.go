package daemon

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/capability"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/procscan"
)

// table is a procTable of made-up processes.
type table map[int]struct {
	ppid  int
	start time.Time
	env   []string
}

func (t table) process(pid int) (procscan.Proc, bool) {
	p, ok := t[pid]
	return procscan.Proc{PID: pid, PPID: p.ppid, Start: p.start}, ok
}

func (t table) environ(pid int) []string { return t[pid].env }

// A token-less call over the socket is from the process at the other end: a process of a
// thread's Claude is that thread's, whatever it dropped from its environment, and one whose
// parents launchd took over is named by the environment it and they started with.
func TestPeerOf(t *testing.T) {
	const daemon = 100
	t0 := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	at := t0.Add(time.Hour)
	tick := func(n int) time.Time { return t0.Add(time.Duration(n) * time.Minute) }
	threadEnv := []string{"HOME=/h", paths.EnvThread + "=s-1", paths.EnvToken + "=cfthr_s-1.sig"}
	stripped := []string{"HOME=/h"}
	known := func(id string) bool { return id == "s-1" }
	base := table{
		1:      {0, tick(0), nil},
		daemon: {1, tick(1), []string{"HOME=/h"}},
		// A thread's Claude, its Bash's shell (macOS keeps a shell's environment to itself) and
		// what that ran without the thread's variables.
		200: {daemon, tick(2), threadEnv},
		201: {200, tick(3), nil},
		202: {201, tick(4), stripped},
		// A terminal of the app's, and what the user runs in it.
		300: {daemon, tick(2), []string{"HOME=/h", "TERM=xterm"}},
		301: {300, tick(3), stripped},
		// The user's own terminal app, outside the daemon.
		400: {1, tick(0), []string{"HOME=/h"}},
		401: {400, tick(2), nil},
		402: {401, tick(3), stripped},
		// What a thread left to launchd, with its variables, without its token, without
		// either, and under a shell whose environment macOS keeps to itself.
		500: {1, tick(5), threadEnv},
		501: {1, tick(5), []string{"HOME=/h", paths.EnvThread + "=s-1"}},
		502: {1, tick(5), stripped},
		503: {1, tick(5), nil},
		504: {503, tick(6), stripped},
		// A tmux server a thread started, and a call from one of its shells.
		600: {1, tick(5), threadEnv},
		601: {600, tick(6), nil},
		602: {601, tick(7), stripped},
		// Another daemon's thread.
		700: {1, tick(5), []string{paths.EnvThread + "=s-9", paths.EnvToken + "=cfthr_s-9.other"}},
		// A process whose parent's number is another's now, which started after it.
		800: {900, tick(8), stripped},
		900: {200, tick(9), threadEnv},
		// A process that started after the call was accepted: its number was another's then.
		1000: {200, at.Add(time.Second), threadEnv},
	}
	for _, tt := range []struct {
		name string
		pid  int
		want peer
	}{
		{"a thread's Claude's command", 202, peer{ours: true, token: "cfthr_s-1.sig"}},
		{"a thread's Claude itself", 200, peer{ours: true, token: "cfthr_s-1.sig"}},
		{"in a terminal of the app's", 301, peer{ours: true}},
		{"in the user's own terminal", 402, peer{}},
		{"the daemon itself", daemon, peer{}},
		{"left to launchd with the thread's token", 500, peer{token: "cfthr_s-1.sig", thread: "s-1"}},
		{"left to launchd naming its thread", 501, peer{thread: "s-1"}},
		{"left to launchd with nothing", 502, peer{}},
		{"left to launchd under a hidden shell", 504, peer{}},
		{"in a thread's tmux", 602, peer{token: "cfthr_s-1.sig", thread: "s-1"}},
		{"another daemon's thread", 700, peer{token: "cfthr_s-9.other"}},
		{"under a parent whose number is another's", 800, peer{}},
		{"started after the call", 1000, peer{}},
		{"gone", 4242, peer{}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if got := peerOf(base, daemon, tt.pid, at, known); got != tt.want {
				t.Errorf("peerOf(%d) = %+v, want %+v", tt.pid, got, tt.want)
			}
		})
	}
}

// What the process at the other end of the socket is comes before the token it sends: a
// process of thread s-2 is s-2 with s-1's token, a process left with a thread's name and not
// its token is refused, and one that is nobody's is the user's, as before.
func TestSocketByPeer(t *testing.T) {
	caps := capability.NewRegistry(nil)
	search, revoke, err := caps.Issue(capability.Scope{Search: "q-1"}, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	ended, revokeEnded, err := caps.Issue(capability.Scope{Search: "q-2"}, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	defer revoke()
	revokeEnded()
	var got capability.Caller
	var scope capability.Scope
	seen := http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		got = capability.CallerFromContext(r.Context())
		scope, _ = capability.FromContext(r.Context())
	})
	other := capability.NewRegistry(nil).ThreadToken("s-1")
	thread := func(id string) capability.Caller { return capability.Caller{Agent: true, Thread: id} }
	for _, tt := range []struct {
		name   string
		peer   peer
		header string
		code   connect.Code // 0: served
		want   capability.Caller
		search string
	}{
		{"a thread's process", peer{ours: true, token: caps.ThreadToken("s-2")}, "", 0, thread("s-2"), ""},
		{"a thread's process with another's token", peer{ours: true, token: caps.ThreadToken("s-2")}, caps.ThreadToken("s-1"), 0, thread("s-2"), ""},
		{"a search's run", peer{ours: true, token: search}, "", 0, capability.Caller{Agent: true}, "q-1"},
		{"a search's run that ended", peer{ours: true, token: ended}, "", connect.CodePermissionDenied, capability.Caller{}, ""},
		{"a terminal of the app's", peer{ours: true}, "", 0, capability.Caller{}, ""},
		{"an action run of a thread", peer{ours: true}, caps.ThreadToken("s-1"), 0, thread("s-1"), ""},
		{"left to launchd with its token", peer{token: caps.ThreadToken("s-1"), thread: "s-1"}, "", 0, thread("s-1"), ""},
		{"left to launchd naming its thread", peer{thread: "s-1"}, "", connect.CodePermissionDenied, capability.Caller{}, ""},
		{"another daemon's thread", peer{token: other}, "", 0, capability.Caller{}, ""},
		{"the user's terminal", peer{}, "", 0, capability.Caller{}, ""},
	} {
		t.Run(tt.name, func(t *testing.T) {
			got, scope = capability.Caller{}, capability.Scope{}
			r := httptest.NewRequest(http.MethodPost, codefoundryv1connect.CommandServiceInvokeProcedure, strings.NewReader("{}"))
			r.Header.Set("Content-Type", "application/json")
			if tt.header != "" {
				r.Header.Set("Authorization", "Bearer "+tt.header)
			}
			r = r.WithContext(context.WithValue(r.Context(), peerKey{}, tt.peer))
			w := httptest.NewRecorder()
			nameThread(caps, seen).ServeHTTP(w, r)
			if tt.code != 0 {
				if w.Code == http.StatusOK || !strings.Contains(w.Body.String(), tt.code.String()) {
					t.Fatalf("served %d %s, want %v", w.Code, w.Body, tt.code)
				}
				return
			}
			if w.Code != http.StatusOK || got != tt.want || scope.Search != tt.search {
				t.Errorf("%d, %+v, search %q; want 200, %+v, %q", w.Code, got, scope.Search, tt.want, tt.search)
			}
		})
	}
}

// Over a real socket: a process this one started is what its environment says, also when the
// request carries no token.
func TestPeerOverTheSocket(t *testing.T) {
	if os.Getenv("CF_PEER_CHILD") != "" {
		return // the child's part is TestPeerChild
	}
	dir, err := os.MkdirTemp("", "cfpeer")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = os.RemoveAll(dir) }()
	sock := filepath.Join(dir, "s")
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	caps := capability.NewRegistry(nil)
	callers := make(chan capability.Caller, 1)
	srv := &http.Server{
		Handler: nameThread(caps, http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
			callers <- capability.CallerFromContext(r.Context())
		})),
		ConnContext: peerContext(kernel{}, func(string) bool { return false }),
	}
	go func() { _ = srv.Serve(ln) }()
	defer func() { _ = srv.Close() }()

	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	child := exec.Command(exe, "-test.run=^TestPeerChild$")
	child.Env = []string{"CF_PEER_CHILD=" + sock, paths.EnvToken + "=" + caps.ThreadToken("s-7")}
	if out, err := child.CombinedOutput(); err != nil {
		t.Fatalf("child: %v\n%s", err, out)
	}
	select {
	case got := <-callers:
		if want := (capability.Caller{Agent: true, Thread: "s-7"}); got != want {
			t.Errorf("caller %+v, want %+v", got, want)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("no request")
	}
}

// TestPeerChild is TestPeerOverTheSocket's child: a call over the socket that carries no token.
func TestPeerChild(t *testing.T) {
	sock := os.Getenv("CF_PEER_CHILD")
	if sock == "" {
		t.Skip("the child of TestPeerOverTheSocket")
	}
	c := &http.Client{Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", sock)
	}}}
	res, err := c.Post("http://daemon"+codefoundryv1connect.CommandServiceInvokeProcedure, "application/json", strings.NewReader("{}"))
	if err != nil {
		t.Fatal(err)
	}
	_, _ = io.Copy(io.Discard, res.Body)
	_ = res.Body.Close()
}
