package daemon

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"strings"
	"time"

	"golang.org/x/sys/unix"

	"github.com/alexwaumann/code-foundry/internal/capability"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/procscan"
)

// Who a call over the Unix socket is from, whatever token it sends: the process at the other end,
// as the kernel names it (LOCAL_PEERPID), and the processes above it.
//
// A process that descends from one the daemon started is what the daemon gave that one: the
// token in its environment, of a thread's Claude, of a thread's action run or of a search's run.
// One that the daemon gave none (a terminal, a plugin, the user's action run) is the user's, as
// it always was.
//
// A process whose parents leave the daemon's before it (launchd adopts what a double fork,
// nohup once its shell has gone, or a tmux server leaves behind) is named by its environment and
// its parents': a thread's token there is that thread's, and a thread of this daemon named there
// without its token is a sign that the call came from that thread, which is refused rather than
// taken as the user's. A process that has dropped both, under parents whose environment macOS
// keeps to itself (its own shells), cannot be told from the user's.

// peer is what the process at the other end of a connection is, for the socket's handler.
type peer struct {
	// ours: it descends from a process that the daemon started.
	ours bool
	// token is the one the daemon gave the process it descends from, or that its environment
	// holds when it descends from none; "" for none.
	token string
	// thread is a thread of this daemon that its environment names without that thread's
	// token, when it descends from no process of the daemon's; "" for none.
	thread string
}

// procTable is what the kernel says of processes: procscan's, or a test's.
type procTable interface {
	// process is pid; false when it is gone.
	process(pid int) (procscan.Proc, bool)
	// environ is the environment pid started with; nil when it cannot be read.
	environ(pid int) []string
}

// kernel is the procTable of this Mac.
type kernel struct{}

func (kernel) process(pid int) (procscan.Proc, bool) {
	p, err := procscan.Get(pid)
	return p, err == nil && p.PID == pid
}

func (kernel) environ(pid int) []string {
	env, _ := procscan.Environ(pid) // unreadable: nothing to say
	return env
}

// maxParents bounds the walk up a process's parents.
const maxParents = 64

// peerOf is what process pid, at the other end of a connection the daemon (process daemon)
// accepted at at, is. known says whether a thread id is one of this daemon's.
func peerOf(t procTable, daemon, pid int, at time.Time, known func(string) bool) peer {
	p, ok := t.process(pid)
	if !ok || p.Start.After(at) {
		return peer{} // gone, and its number may be another's now
	}
	var envs [][]string
	for range maxParents {
		if p.PID == daemon {
			return peer{}
		}
		env := t.environ(p.PID)
		if p.PPID == daemon {
			// The daemon started it, and what it holds is what the daemon gave it: a process
			// cannot change the environment it started with.
			return peer{ours: true, token: getenv(env, paths.EnvToken)}
		}
		envs = append(envs, env)
		parent, ok := t.process(p.PPID)
		if p.PPID <= 1 || !ok || parent.Start.After(p.Start) {
			break // launchd's, or a parent gone whose number is another's
		}
		p = parent
	}
	var out peer
	for _, env := range envs {
		if out.token == "" {
			out.token = getenv(env, paths.EnvToken)
		}
		if id := getenv(env, paths.EnvThread); out.thread == "" && id != "" && known(id) {
			out.thread = id
		}
	}
	return out
}

// getenv is key's value in env, the first one as getenv(3) takes it.
func getenv(env []string, key string) string {
	for _, kv := range env {
		if v, ok := strings.CutPrefix(kv, key+"="); ok {
			return v
		}
	}
	return ""
}

type peerKey struct{}

// peerContext is the Unix socket's ConnContext: ctx with what the process at the other end of
// the connection is (peerOf), read as it is accepted.
func peerContext(t procTable, known func(string) bool) func(context.Context, net.Conn) context.Context {
	daemon := os.Getpid()
	return func(ctx context.Context, c net.Conn) context.Context {
		at := time.Now()
		pid, err := peerPID(c)
		if err != nil {
			return ctx
		}
		return context.WithValue(ctx, peerKey{}, peerOf(t, daemon, pid, at, known))
	}
}

// peerPID is the process at the other end of the Unix socket connection c.
func peerPID(c net.Conn) (int, error) {
	uc, ok := c.(*net.UnixConn)
	if !ok {
		return 0, errors.New("not a Unix socket")
	}
	raw, err := uc.SyscallConn()
	if err != nil {
		return 0, fmt.Errorf("peer of the socket: %w", err)
	}
	var pid int
	var perr error
	if err := raw.Control(func(fd uintptr) {
		pid, perr = unix.GetsockoptInt(int(fd), unix.SOL_LOCAL, unix.LOCAL_PEERPID)
	}); err != nil {
		return 0, fmt.Errorf("peer of the socket: %w", err)
	}
	if perr != nil {
		return 0, fmt.Errorf("peer of the socket: %w", perr)
	}
	return pid, nil
}

// peerFrom is what peerContext put in ctx; the zero peer for none.
func peerFrom(ctx context.Context) peer {
	p, _ := ctx.Value(peerKey{}).(peer)
	return p
}

// errPeerThread refuses a call that came from a process of thread, which its parents did not
// lead to.
func errPeerThread(thread string) error {
	return fmt.Errorf("this call came from a process of thread %s (%s names it), but not over the thread's own line "+
		"of processes, so it is not taken as the user's: call from the thread itself, which has its %s, "+
		"or from your own terminal", thread, paths.EnvThread, paths.EnvToken)
}

// errPeerAgent refuses a call from a process that the daemon started with a token that no
// longer opens anything (a search that ended).
var errPeerAgent = errors.New("this call came from a process that was started for an agent whose credential has ended")

// servePeer serves a request over the socket by the process it came from (peerFrom), and reports
// whether it did: false leaves it to the token it sends, if any, and else to the user.
func servePeer(w http.ResponseWriter, r *http.Request, caps *capability.Registry, next http.Handler) bool {
	p := peerFrom(r.Context())
	if p.token != "" {
		if id, ok := caps.Thread(p.token); ok {
			serveThread(w, r, id, next)
			return true
		}
		if s, ok := caps.Lookup(p.token); ok {
			serveScoped(w, r, s, next)
			return true
		}
		if p.ours {
			// What the daemon gave a process opens nothing now: a search's, that ended.
			refuse(w, r, errPeerAgent)
			return true
		}
		// Else it is of another daemon, or of none: it says nothing here.
	}
	if p.thread != "" {
		refuse(w, r, errPeerThread(p.thread))
		return true
	}
	return false
}
