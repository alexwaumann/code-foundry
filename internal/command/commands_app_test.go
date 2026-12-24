package command_test

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/pageop/pageoptest"
	"github.com/alexwaumann/code-foundry/internal/presence"
	"github.com/alexwaumann/code-foundry/internal/version"
)

func newUpdateRegistry(t *testing.T, u *commandtest.Update, s *commandtest.Thread, restart func()) *command.Registry {
	t.Helper()
	return newAppRegistry(t, u, s, command.AppDeps{Restart: restart})
}

// newAppRegistry is the app.* and daemon.* commands with d, on u and s, which app.status reads.
func newAppRegistry(t *testing.T, u *commandtest.Update, s *commandtest.Thread, d command.AppDeps) *command.Registry {
	t.Helper()
	reg := newRegistry()
	start := time.Unix(1000, 0)
	d.Update, d.Thread = u, s
	d.Daemon = command.DaemonInfo{PID: 42, Version: version.Info{Version: "v0.1.0"}, Started: start, Home: "/h", Socket: "/h/daemon.sock",
		Now: func() time.Time { return start.Add(90 * time.Second) }}
	if err := command.RegisterApp(reg, d); err != nil {
		t.Fatal(err)
	}
	pd := pageoptest.Deps()
	pd.Update, pd.Health = updateService{u}, healthService{}
	pd.App = &pageop.AppProcess{PID: 42, Started: start, Home: "/h", Socket: "/h/daemon.sock",
		Presence: func() presence.State { return presence.State{Kind: presence.Foreground, Attended: true} }, Windows: func() int { return 1 }}
	reg.SetData(pageData(t, pd))
	return reg
}

// updateService and healthService are what app.status reads of the update and of the build.
type updateService struct{ *commandtest.Update }

func (u updateService) Watch(context.Context, *connect.Request[v1.WatchUpdateRequest], *connect.ServerStream[v1.UpdateEvent]) error {
	return connect.NewError(connect.CodeUnimplemented, nil)
}

type healthService struct {
	codefoundryv1connect.UnimplementedHealthServiceHandler
}

func (healthService) Version(context.Context, *connect.Request[v1.VersionRequest]) (*connect.Response[v1.VersionResponse], error) {
	return connect.NewResponse(&v1.VersionResponse{Version: "v0.1.0", Commit: "abcdef0123456789", GoVersion: "go1.26"}), nil
}

func TestAppUpdateTitle(t *testing.T) {
	st := func(s v1.UpdateState, target string) *v1.UpdateStatus {
		return &v1.UpdateStatus{State: s, TargetVersion: target, Enabled: true, CurrentVersion: "v0.1.0"}
	}
	tests := []struct {
		name   string
		status *v1.UpdateStatus
		err    error
		title  string
	}{
		{"idle", st(v1.UpdateState_UPDATE_STATE_IDLE, ""), nil, "Check for Updates"},
		{"available", st(v1.UpdateState_UPDATE_STATE_AVAILABLE, "v0.2.0"), nil, "Download v0.2.0"},
		{"failed retries", st(v1.UpdateState_UPDATE_STATE_FAILED, "v0.2.0"), nil, "Download v0.2.0"},
		{"downloading", st(v1.UpdateState_UPDATE_STATE_DOWNLOADING, "v0.2.0"), nil, "Check for Updates"},
		{"downloaded", st(v1.UpdateState_UPDATE_STATE_DOWNLOADED, "v0.2.0"), nil, "Check for Updates"},
		{"service down", nil, errors.New("unimplemented"), "Check for Updates"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg := newUpdateRegistry(t, &commandtest.Update{Status: tt.status, Err: tt.err}, &commandtest.Thread{}, nil)
			for _, l := range reg.List(command.Context{}, true) {
				if l.Name == "app.update" {
					if !l.Available || l.Title != tt.title {
						t.Fatalf("available=%v title=%q, want true %q", l.Available, l.Title, tt.title)
					}
					return
				}
			}
			t.Fatal("app.update not listed")
		})
	}
}

func TestAppUpdateCommands(t *testing.T) {
	ctx := context.Background()
	tests := []struct {
		name    string
		command string
		args    map[string]string
		status  *v1.UpdateStatus
		deliver int32
		want    string
		// asked are the calls of the update service that are made, in order.
		asked []any
	}{
		{name: "up to date", command: "app.update", status: &v1.UpdateStatus{State: v1.UpdateState_UPDATE_STATE_IDLE, Enabled: true, CurrentVersion: "v0.1.0"},
			want: "Code Foundry v0.1.0 is up to date", asked: []any{&v1.GetUpdateStatusRequest{}, &v1.CheckForUpdateRequest{}}},
		{name: "a check that downloads by itself", command: "app.update", status: &v1.UpdateStatus{State: v1.UpdateState_UPDATE_STATE_DOWNLOADING, Enabled: true, TargetVersion: "v0.2.0"},
			want: "downloading v0.2.0", asked: []any{&v1.GetUpdateStatusRequest{}, &v1.CheckForUpdateRequest{}}},
		{name: "one found downloads without a check", command: "app.update", status: &v1.UpdateStatus{State: v1.UpdateState_UPDATE_STATE_AVAILABLE, Enabled: true, TargetVersion: "v0.2.0"},
			want: "downloading v0.2.0", asked: []any{&v1.GetUpdateStatusRequest{}, &v1.DownloadUpdateRequest{}}},
		{name: "a failed download again", command: "app.update", status: &v1.UpdateStatus{State: v1.UpdateState_UPDATE_STATE_FAILED, Enabled: true, TargetVersion: "v0.2.0"},
			want: "downloading v0.2.0", asked: []any{&v1.GetUpdateStatusRequest{}, &v1.DownloadUpdateRequest{}}},
		{name: "up to date on tip", command: "app.update", status: &v1.UpdateStatus{State: v1.UpdateState_UPDATE_STATE_IDLE, Enabled: true, CurrentVersion: "v0.2.0-tip.1", LatestVersion: "v0.2.0-tip.1", Channel: "tip"},
			want: "Code Foundry v0.2.0-tip.1 is up to date (tip channel)"},
		{
			name: "on stable, older than this tip build", command: "app.update",
			status: &v1.UpdateStatus{State: v1.UpdateState_UPDATE_STATE_IDLE, Enabled: true, CurrentVersion: "v0.15.0-tip.2", LatestVersion: "v0.14.41", Channel: "stable"},
			want:   "Code Foundry v0.15.0-tip.2 is up to date; stable v0.14.41 is older than this build; the next stable release will move you (stable channel)",
		},
		{name: "the window with a window", command: "app.restart", args: map[string]string{"window": "true"}, deliver: 1, want: "relaunching the app"},
		{name: "the window without a window", command: "app.restart", args: map[string]string{"window": "true"}, want: "no app window is connected; open it with `code-foundry app open`"},
		{name: "status downloading", command: "app.status", status: &v1.UpdateStatus{State: v1.UpdateState_UPDATE_STATE_DOWNLOADING, Enabled: true, TargetVersion: "v0.2.0"},
			want: "Code Foundry v0.1.0 (abcdef012345) go1.26; downloading v0.2.0 (stable channel)\ndaemon: pid 42, up 1m30s, home /h\nwindow: foreground+attended (the user is looking at the app), 1 open"},
		{name: "status downloaded", command: "app.status", status: &v1.UpdateStatus{State: v1.UpdateState_UPDATE_STATE_DOWNLOADED, Enabled: true, TargetVersion: "v0.2.0"},
			want: "Code Foundry v0.1.0 (abcdef012345) go1.26; v0.2.0 downloaded; restart Code Foundry to install it (stable channel)\n"},
		{name: "status failed", command: "app.status", status: &v1.UpdateStatus{State: v1.UpdateState_UPDATE_STATE_FAILED, Enabled: true, TargetVersion: "v0.2.0", FailureReason: "checksum mismatch"},
			want: "; updating to v0.2.0 failed: checksum mismatch (stable channel)\n"},
		{name: "status disabled", command: "app.status", status: &v1.UpdateStatus{State: v1.UpdateState_UPDATE_STATE_IDLE, DisabledReason: "dev build", Channel: "tip"},
			want: "; updates disabled (dev build)\n"},
		{name: "status installed", command: "app.status", status: &v1.UpdateStatus{State: v1.UpdateState_UPDATE_STATE_RESTART_REQUIRED, Enabled: true, TargetVersion: "v0.2.0"},
			want: "; v0.2.0 installed and the app relaunched; restart Code Foundry to apply (stable channel)\n"},
		{
			name: "status on stable, older than this tip build", command: "app.status",
			status: &v1.UpdateStatus{State: v1.UpdateState_UPDATE_STATE_IDLE, Enabled: true, CurrentVersion: "v0.15.0-tip.2", LatestVersion: "v0.14.41", Channel: "stable", LastCheckedAt: timestamppb.Now()},
			want:   "; up to date; stable v0.14.41 is older than this build; the next stable release will move you (stable channel)\n",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			// The updater always follows a channel; app.status refuses a status without one.
			if tt.status != nil && tt.status.Channel == "" {
				tt.status.Channel = "stable"
			}
			u := &commandtest.Update{Status: tt.status, Delivered: tt.deliver}
			reg := newUpdateRegistry(t, u, &commandtest.Thread{}, nil)
			res, err := reg.Invoke(ctx, command.Context{}, tt.command, tt.args)
			if err != nil {
				t.Fatal(err)
			}
			if !strings.Contains(res.Message, tt.want) {
				t.Fatalf("message %q, want %q", res.Message, tt.want)
			}
			if tt.asked == nil {
				return
			}
			var calls []any
			for _, r := range u.Requests() {
				switch r.(type) {
				case *v1.GetUpdateStatusRequest, *v1.CheckForUpdateRequest, *v1.DownloadUpdateRequest:
					calls = append(calls, r)
				}
			}
			// app.status, which the result is read from, asks too, after the command.
			if len(calls) < len(tt.asked) {
				t.Fatalf("asked %v, want %v first", calls, tt.asked)
			}
			for i, want := range tt.asked {
				if reflect.TypeOf(calls[i]) != reflect.TypeOf(want) {
					t.Fatalf("asked %T as call %d, want %T (%v)", calls[i], i, want, calls)
				}
			}
		})
	}
}

// app.status is the version, the update, the daemon and the window in one.
func TestAppStatusJSON(t *testing.T) {
	reg := newUpdateRegistry(t, &commandtest.Update{Status: &v1.UpdateStatus{State: v1.UpdateState_UPDATE_STATE_AVAILABLE, Enabled: true, CurrentVersion: "v0.1.0", TargetVersion: "v0.2.0", Channel: "stable"}}, &commandtest.Thread{}, nil)
	res, err := reg.Invoke(context.Background(), command.Context{}, "app.status", nil)
	if err != nil {
		t.Fatal(err)
	}
	got, err := res.EncodeJSON()
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`"version":"v0.1.0"`, `"commit":"abcdef0123456789"`, `"daemon":{"pid":42,"startedAt":"`, `"home":"/h","socket":"/h/daemon.sock"}`,
		`"window":{"state":"foreground","attended":true,"windows":1}`, `"update":{"state":"available","currentVersion":"v0.1.0","targetVersion":"v0.2.0"`} {
		if !strings.Contains(string(got), want) {
			t.Errorf("JSON %s, want %s in it", got, want)
		}
	}
}

// A restart cuts off threads by archive's predicate: working, waiting on an answer,
// background agents or shells running, or the turn reporting one that just ended. Idle
// and stopped threads start again with their next message.
func TestRestartCost(t *testing.T) {
	const (
		connected    = v1.ThreadState_THREAD_STATE_CONNECTED
		starting     = v1.ThreadState_THREAD_STATE_STARTING
		disconnected = v1.ThreadState_THREAD_STATE_DISCONNECTED
		busy         = v1.ThreadStatus_THREAD_STATUS_BUSY
		idle         = v1.ThreadStatus_THREAD_STATUS_IDLE
		attention    = v1.ThreadStatus_THREAD_STATUS_NEEDS_ATTENTION
	)
	th := func(st v1.ThreadState, status v1.ThreadStatus, reason string) *v1.Thread {
		return &v1.Thread{State: st, Status: status, StatusReason: reason}
	}
	shells := func(n int32) *v1.Thread {
		return &v1.Thread{State: connected, Status: idle, StatusReason: "at prompt", BackgroundShellsRunning: n}
	}
	tests := []struct {
		name     string
		threads  []*v1.Thread
		want     command.RestartCost
		wantText string
	}{
		{"none", nil, command.RestartCost{}, ""},
		{"busy and starting", []*v1.Thread{th(connected, busy, "working"), th(starting, 0, "")},
			command.RestartCost{Threads: 2, MidTurn: 2}, "2 threads working or waiting on you"},
		{"a permission prompt and a question", []*v1.Thread{th(connected, attention, "permission: Bash ls"), th(connected, attention, "question: Which?")},
			command.RestartCost{Threads: 2, MidTurn: 2}, "2 threads working or waiting on you"},
		{"idle and finished do not count", []*v1.Thread{th(connected, idle, "at prompt"), th(connected, attention, "finished")},
			command.RestartCost{}, ""},
		{"stopped threads do not count", []*v1.Thread{th(disconnected, attention, "permission: x"), {State: disconnected, BackgroundShellsRunning: 1}},
			command.RestartCost{}, ""},
		{"background work counts", []*v1.Thread{shells(2), {State: connected, Status: attention, StatusReason: "finished", BackgroundAgentsRunning: 1}},
			command.RestartCost{Threads: 2, Agents: 1, Shells: 2}, "1 background agent and 2 shells"},
		{"the wake hold counts", []*v1.Thread{{State: connected, Status: idle, BackgroundWakePending: true}},
			command.RestartCost{Threads: 1, Waking: 1}, "1 thread about to report finished background work"},
		{"everything", []*v1.Thread{th(connected, busy, "working"), shells(1), {State: connected, Status: idle, BackgroundWakePending: true}},
			command.RestartCost{Threads: 3, MidTurn: 1, Shells: 1, Waking: 1},
			"1 thread working or waiting on you, 1 background shell and 1 thread about to report finished background work"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := command.RestartCostOf(tt.threads)
			if got != tt.want || got.String() != tt.wantText {
				t.Fatalf("RestartCostOf = %+v %q, want %+v %q", got, got.String(), tt.want, tt.wantText)
			}
		})
	}
}

func TestAppRestart(t *testing.T) {
	ctx := context.Background()
	busy := &v1.Thread{Id: "s1", State: v1.ThreadState_THREAD_STATE_CONNECTED, Status: v1.ThreadStatus_THREAD_STATUS_BUSY}
	busy2 := &v1.Thread{Id: "s2", State: v1.ThreadState_THREAD_STATE_CONNECTED, Status: v1.ThreadStatus_THREAD_STATUS_BUSY}
	idle := &v1.Thread{Id: "s3", State: v1.ThreadState_THREAD_STATE_CONNECTED, Status: v1.ThreadStatus_THREAD_STATUS_IDLE}
	dead := &v1.Thread{Id: "s4", State: v1.ThreadState_THREAD_STATE_DISCONNECTED, Status: v1.ThreadStatus_THREAD_STATUS_BUSY}
	asking := &v1.Thread{Id: "s5", State: v1.ThreadState_THREAD_STATE_CONNECTED, Status: v1.ThreadStatus_THREAD_STATUS_NEEDS_ATTENTION, StatusReason: "question: Which?"}
	const quiet = "Restart Code Foundry? Threads keep their history; a message starts each again."
	tests := []struct {
		name    string
		threads []*v1.Thread
		status  v1.UpdateState
		restart bool
		windows int32
		backErr bool // RequestRestart fails
		// installErr fails Install (the status is DOWNLOADED).
		installErr error
		wantMsg    string
		wantJSON   command.AppRestart
		restarts   int
		// wantConfirm is the confirmation message of an unconfirmed invoke.
		wantConfirm string
	}{
		{
			name: "two busy threads and a question", threads: []*v1.Thread{busy, busy2, idle, asking}, status: v1.UpdateState_UPDATE_STATE_INSTALLED, restart: true, windows: 1,
			wantMsg:     "restarting Code Foundry (cuts off 3 threads working or waiting on you); the app relaunches once the daemon has stopped",
			wantJSON:    command.AppRestart{ThreadsInterrupted: 3, Windows: 1},
			restarts:    1,
			wantConfirm: "3 threads working or waiting on you will be cut off. Restart Code Foundry anyway?",
		},
		{
			name: "one busy thread", threads: []*v1.Thread{busy}, status: v1.UpdateState_UPDATE_STATE_RESTART_REQUIRED, restart: true, windows: 1,
			wantMsg:     "restarting Code Foundry (cuts off 1 thread working or waiting on you); the app relaunches once the daemon has stopped",
			wantJSON:    command.AppRestart{ThreadsInterrupted: 1, Windows: 1},
			restarts:    1,
			wantConfirm: "1 thread working or waiting on you will be cut off. Restart Code Foundry anyway?",
		},
		{
			name: "nothing working", threads: []*v1.Thread{idle, dead}, status: v1.UpdateState_UPDATE_STATE_IDLE, restart: true, windows: 2,
			wantMsg:     "restarting Code Foundry; the app relaunches once the daemon has stopped",
			wantJSON:    command.AppRestart{Windows: 2},
			restarts:    1,
			wantConfirm: quiet,
		},
		{
			name: "no window connected", status: v1.UpdateState_UPDATE_STATE_INSTALLED, restart: true, windows: 0,
			wantMsg:     "restarting the daemon; no app window is connected (open it with `code-foundry app open`)",
			wantJSON:    command.AppRestart{},
			restarts:    1,
			wantConfirm: quiet,
		},
		{
			// The download is cut off; the restarted daemon downloads again.
			name: "restarts while downloading", threads: []*v1.Thread{busy}, status: v1.UpdateState_UPDATE_STATE_DOWNLOADING, restart: true, windows: 1,
			wantMsg:     "restarting Code Foundry (cuts off 1 thread working or waiting on you); the app relaunches once the daemon has stopped",
			wantJSON:    command.AppRestart{ThreadsInterrupted: 1, Windows: 1},
			restarts:    1,
			wantConfirm: "1 thread working or waiting on you will be cut off. Restart Code Foundry anyway?",
		},
		{
			name: "installs a download first", threads: []*v1.Thread{busy}, status: v1.UpdateState_UPDATE_STATE_DOWNLOADED, restart: true, windows: 1,
			wantMsg:     "installed v0.2.0; restarting Code Foundry (cuts off 1 thread working or waiting on you); the app relaunches once the daemon has stopped",
			wantJSON:    command.AppRestart{ThreadsInterrupted: 1, Windows: 1, Installed: "v0.2.0"},
			restarts:    1,
			wantConfirm: "1 thread working or waiting on you will be cut off. Install v0.2.0 and restart Code Foundry anyway?",
		},
		{
			name: "installs a download, no window", status: v1.UpdateState_UPDATE_STATE_DOWNLOADED, restart: true,
			wantMsg:     "installed v0.2.0; restarting the daemon; no app window is connected (open it with `code-foundry app open`)",
			wantJSON:    command.AppRestart{Installed: "v0.2.0"},
			restarts:    1,
			wantConfirm: "Install v0.2.0 and restart Code Foundry? Threads keep their history; a message starts each again.",
		},
		{
			name: "a failed install restarts nothing", status: v1.UpdateState_UPDATE_STATE_DOWNLOADED, restart: true, windows: 1,
			installErr:  errors.New("installer: exit status 1: error: no staged download"),
			wantConfirm: "Install v0.2.0 and restart Code Foundry? Threads keep their history; a message starts each again.",
		},
		{
			name: "no restart hook", status: v1.UpdateState_UPDATE_STATE_INSTALLED,
			wantConfirm: quiet,
		},
		{
			name: "notify fails", status: v1.UpdateState_UPDATE_STATE_INSTALLED, restart: true, backErr: true,
			wantConfirm: quiet,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			u := &commandtest.Update{Status: &v1.UpdateStatus{State: tt.status, TargetVersion: "v0.2.0"}, Delivered: tt.windows, InstallErr: tt.installErr}
			restarts := 0
			var restart func()
			if tt.restart {
				restart = func() {
					restarts++
					// GUIs are told before the daemon stops.
					if !requested(u, commandtest.RequestRestart{}) {
						t.Error("Restart called before RequestRestart")
					}
					if tt.status == v1.UpdateState_UPDATE_STATE_DOWNLOADED && !requested(u, commandtest.InstallUpdate{}) {
						t.Error("Restart called before Install")
					}
				}
			}
			reg := newUpdateRegistry(t, u, &commandtest.Thread{Others: tt.threads}, restart)
			// Unconfirmed: asks first, counting busy threads, and neither notifies nor restarts.
			_, err := reg.Invoke(ctx, command.Context{}, "app.restart", nil)
			var ce *command.ConfirmError
			if !errors.As(err, &ce) || ce.Message != tt.wantConfirm {
				t.Fatalf("unconfirmed err = %v, want ConfirmError %q", err, tt.wantConfirm)
			}
			if requested(u, commandtest.RequestRestart{}) {
				t.Fatal("unconfirmed invoke notified GUIs")
			}
			if tt.backErr {
				// Every call fails now; Run reaches the notify, which must abort before the
				// restart.
				u.Err = errors.New("unavailable")
			}
			res, err := reg.Invoke(ctx, command.Context{}, "app.restart", nil, command.Confirmed(true))
			switch {
			case !tt.restart:
				if err == nil || !strings.Contains(err.Error(), "cannot restart") {
					t.Fatalf("err = %v", err)
				}
			case tt.backErr:
				if err == nil || !strings.Contains(err.Error(), "notify the app") {
					t.Fatalf("err = %v, want a notify error", err)
				}
			case tt.installErr != nil:
				if !errors.Is(err, tt.installErr) || !strings.Contains(err.Error(), "install v0.2.0: ") {
					t.Fatalf("err = %v, want the install error", err)
				}
				if requested(u, commandtest.RequestRestart{}) {
					t.Fatal("a failed install still notified GUIs")
				}
			default:
				if err != nil || res.Message != tt.wantMsg {
					t.Fatalf("got %q, %v; want %q", res.Message, err, tt.wantMsg)
				}
				if got, ok := res.JSON.(command.AppRestart); !ok || got != tt.wantJSON {
					t.Fatalf("JSON = %#v, want %#v", res.JSON, tt.wantJSON)
				}
			}
			if restarts != tt.restarts {
				t.Fatalf("restarts = %d, want %d", restarts, tt.restarts)
			}
			if tt.status != v1.UpdateState_UPDATE_STATE_DOWNLOADED && requested(u, commandtest.InstallUpdate{}) {
				t.Fatal("installed without a download")
			}
		})
	}
}

func TestAppRestartTitle(t *testing.T) {
	tests := []struct {
		state v1.UpdateState
		want  string
	}{
		{v1.UpdateState_UPDATE_STATE_DOWNLOADED, "Install v0.2.0 and Restart"},
		{v1.UpdateState_UPDATE_STATE_INSTALLED, "Restart Code Foundry"},
		{v1.UpdateState_UPDATE_STATE_IDLE, "Restart Code Foundry"},
	}
	for _, tt := range tests {
		t.Run(tt.state.String(), func(t *testing.T) {
			reg := newUpdateRegistry(t, &commandtest.Update{Status: &v1.UpdateStatus{State: tt.state, TargetVersion: "v0.2.0"}}, &commandtest.Thread{}, func() {})
			for _, l := range reg.List(command.Context{}, true) {
				if l.Name == "app.restart" {
					if l.Title != tt.want {
						t.Fatalf("title %q, want %q", l.Title, tt.want)
					}
					return
				}
			}
			t.Fatal("app.restart not listed")
		})
	}
}

// requested reports whether u received a request of m's type.
func requested(u *commandtest.Update, m any) bool {
	for _, r := range u.Requests() {
		if reflect.TypeOf(r) == reflect.TypeOf(m) {
			return true
		}
	}
	return false
}

// daemon.stop asks first, also with nothing working, and leaves the daemon off.
func TestDaemonStop(t *testing.T) {
	ctx := context.Background()
	live := &v1.Thread{Id: "s1", State: v1.ThreadState_THREAD_STATE_CONNECTED, Status: v1.ThreadStatus_THREAD_STATUS_BUSY}
	idle := &v1.Thread{Id: "s3", State: v1.ThreadState_THREAD_STATE_CONNECTED, Status: v1.ThreadStatus_THREAD_STATUS_IDLE}
	shell := &v1.Thread{Id: "s4", State: v1.ThreadState_THREAD_STATE_CONNECTED, Status: v1.ThreadStatus_THREAD_STATUS_IDLE, BackgroundShellsRunning: 1}
	const after = " It stays off until `code-foundry daemon start`, or Start in the app, starts it."
	tests := []struct {
		name        string
		thread      *v1.Thread
		stop        bool
		stopErr     error
		wantMsg     string
		wantConfirm string
	}{
		{"one working thread", live, true, nil, "stopping the daemon (cuts off 1 thread working or waiting on you); it stays off until `code-foundry daemon start` starts it",
			"1 thread working or waiting on you will be cut off. Stop the daemon anyway?" + after},
		{"background work is cut off too", shell, true, nil, "stopping the daemon (cuts off 1 background shell); it stays off until `code-foundry daemon start` starts it",
			"1 background shell will be cut off. Stop the daemon anyway?" + after},
		{"nothing working", idle, true, nil, "stopping the daemon; it stays off until `code-foundry daemon start` starts it", "Stop the daemon? Threads keep their history." + after},
		{"the mark cannot be written", idle, true, errors.New("read-only"), "", "Stop the daemon? Threads keep their history." + after},
		{"no stop hook", live, false, nil, "", "1 thread working or waiting on you will be cut off. Stop the daemon anyway?" + after},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			stops := 0
			var stop func() error
			if tt.stop {
				stop = func() error { stops++; return tt.stopErr }
			}
			reg := newAppRegistry(t, &commandtest.Update{}, &commandtest.Thread{Current: tt.thread}, command.AppDeps{Stop: stop})
			_, err := reg.Invoke(ctx, command.Context{}, "daemon.stop", nil)
			var ce *command.ConfirmError
			if !errors.As(err, &ce) || ce.Message != tt.wantConfirm {
				t.Fatalf("unconfirmed err = %v, want ConfirmError %q", err, tt.wantConfirm)
			}
			if stops != 0 {
				t.Fatal("stopped unconfirmed")
			}
			res, err := reg.Invoke(ctx, command.Context{}, "daemon.stop", nil, command.Confirmed(true))
			switch {
			case !tt.stop:
				if err == nil || !strings.Contains(err.Error(), "cannot stop") {
					t.Fatalf("err = %v", err)
				}
			case tt.stopErr != nil:
				if !errors.Is(err, tt.stopErr) {
					t.Fatalf("err = %v, want %v", err, tt.stopErr)
				}
			default:
				if err != nil || res.Message != tt.wantMsg {
					t.Fatalf("got %q, %v; want %q", res.Message, err, tt.wantMsg)
				}
			}
		})
	}
}

// app.restart --window cuts nothing off, so it asks nothing.
func TestAppRestartWindowAsksNothing(t *testing.T) {
	u := &commandtest.Update{Delivered: 1}
	busy := &v1.Thread{Id: "s1", State: v1.ThreadState_THREAD_STATE_CONNECTED, Status: v1.ThreadStatus_THREAD_STATUS_BUSY}
	reg := newUpdateRegistry(t, u, &commandtest.Thread{Current: busy}, func() { t.Error("the daemon restarted") })
	res, err := reg.Invoke(context.Background(), command.Context{}, "app.restart", map[string]string{"window": "true"})
	if err != nil || res.Message != "relaunching the app" || !requested(u, commandtest.RelaunchApp{}) || requested(u, commandtest.RequestRestart{}) {
		t.Fatalf("got %q, %v; requests %v", res.Message, err, u.Requests())
	}
}

// app.open starts the window, which shows the one that runs.
func TestAppOpen(t *testing.T) {
	opened := 0
	reg := newAppRegistry(t, &commandtest.Update{}, &commandtest.Thread{}, command.AppDeps{OpenWindow: func() (string, error) { opened++; return "/app/Code Foundry", nil }})
	res, err := reg.Invoke(context.Background(), command.Context{}, "app.open", nil)
	if err != nil || res.Message != "opened /app/Code Foundry" || opened != 1 {
		t.Fatalf("got %q, %v, %d", res.Message, err, opened)
	}
	reg = newAppRegistry(t, &commandtest.Update{}, &commandtest.Thread{}, command.AppDeps{OpenWindow: func() (string, error) { return "", errors.New("Code Foundry not found") }})
	if _, err := reg.Invoke(context.Background(), command.Context{}, "app.open", nil); err == nil || !strings.Contains(err.Error(), "not found") {
		t.Fatalf("err = %v", err)
	}
}
