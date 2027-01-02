// Package fakeclaude is a fake `claude -p` for the thread store's tests, built as
// cmd/fakeclaude. It is its own small binary rather than the test binary re-executing
// itself because a race-instrumented process takes about a second to start on macOS
// (shadow memory), and the suite starts it a few hundred times.
//
// With CF_FAKE_CLAUDE set to a captured stream (internal/claudestream/testdata) it
// answers the control requests the daemon sends, and for every user message replays
// the next turn of the capture (lines up to and including a result), stopping at each
// can_use_tool until the daemon answers. Everything the daemon writes to stdin is
// appended to CF_FAKE_CLAUDE_LOG (and to CF_FAKE_CLAUDE_LOG.<pid>, this process's own),
// and argv to CF_FAKE_CLAUDE_ARGV (and CF_FAKE_CLAUDE_ARGV.<pid>). CF_FAKE_CLAUDE_SPAWN
// names a directory where each process writes <pid>.json: its argv, working directory
// and environment (Spawn).
//
// Signals end the process the way Claude ends on its own: SIGUSR1 exits 0 (/exit),
// SIGUSR2 exits 1 (a crash), each after a stderr line.
//
// MCP: CF_FAKE_CLAUDE_MCP names a capture like claudestream/testdata/mcp.jsonl; mcp_status
// answers with its first mcp_status reply, and mcp_reconnect of a server takes that
// server's entry from the last reply when it changed there, else answers with the
// server's error (or "Server not found"). Without it mcp_status answers no servers.
// CF_FAKE_CLAUDE_MCP_EMPTY=<n> makes a process's first n mcp_status answers list no
// servers and CF_FAKE_CLAUDE_MCP_PENDING=<n> the n after those list every server pending
// (Claude starting them in the background).
//
// Slash commands: CF_FAKE_CLAUDE_COMMANDS names a capture like
// claudestream/testdata/commands.jsonl; initialize answers with its initialize reply's
// commands (InitCommands). Without it initialize lists none. CF_FAKE_CLAUDE_VERSION is
// the reply's claude_code_version, and CF_FAKE_CLAUDE_REFUSE_FLAG=<flag> makes a process
// started with that flag exit 1 at once, as Claude does for an option it refuses.
//
// A message sent mid-turn: with CF_FAKE_CLAUDE_QUEUE (any value) its turn replays once the turn
// before it ended, as Claude takes a message sent while it works after the turn it is in, and
// each message gets Claude's command_lifecycle frames: queued as it arrives, started as its turn
// begins, completed at its end. Without it the turns replay side by side, with no frames.
//
// Knobs for the effort restart's tests: CF_FAKE_CLAUDE_EXIT_DELAY (a duration) keeps
// the process alive that long after stdin closes; CF_FAKE_CLAUDE_EXIT_GATE=<dir> keeps it
// until <dir>/open exists, and says that it waits there with a file <dir>/<pid>;
// CF_FAKE_CLAUDE_RESUME_EXIT (a code)
// makes a process started with --resume print to stderr and exit with it at once.
// CF_FAKE_CLAUDE_RESUME_HANG (any value) makes a process started with --resume never
// answer initialize. CF_FAKE_CLAUDE_ONCE=<path> limits RESUME_EXIT and RESUME_HANG to the
// first resumed process (the one that creates <path>); later ones start normally.
// CF_FAKE_CLAUDE_INIT_GATE=<path> holds the initialize answer until <path> exists (the
// lifecycle tests' slow start). CF_FAKE_CLAUDE_RESUME_FIXTURE=<capture> makes a process
// started with --resume replay that capture instead of CF_FAKE_CLAUDE: a capture that
// asks a permission would otherwise ask it again, under the same request id, for the
// first message the resumed process gets.
//
// set_cwd: answered ok with transcript_relocated (Claude moves the transcript; the fake
// writes none). With CF_FAKE_CLAUDE_SET_CWD_REFUSE=<message> it is refused with status
// "error" and that message (a thread move's failure path). With
// CF_FAKE_CLAUDE_SET_CWD_TRUST_ONCE=<path> the first set_cwd (the one that creates <path>)
// answers needs_trust, as a Claude started before the folder was trusted does;
// CF_FAKE_CLAUDE_SET_CWD_NEEDS_TRUST (any value) answers needs_trust every time.
// CF_FAKE_CLAUDE_SET_CWD_GATE=<path> holds every set_cwd answer until <path> exists, and
// CF_FAKE_CLAUDE_SET_CWD_ERROR=<message> answers with a control error (a set_cwd whose
// answer is lost). CF_FAKE_CLAUDE_SET_CWD_ECHO names a capture of what real Claude writes
// around an ok answer (claudestream/testdata/set-cwd.jsonl): its lines before the
// control_response are written before the answer, the ones after it after (SetCwdEcho).
//
// A stuck Claude: with CF_FAKE_CLAUDE_STALL set, the first user message starts its turn
// (the turn's lines but its result), then the process stops reading stdin for good
// and ignores SIGTERM (its event loop is stuck): control requests go unanswered, and a
// write bigger than the pipe's buffer blocks. SIGKILL ends it.
//
// A Claude that works on: with CF_FAKE_CLAUDE_WORK_ON set, the first user message starts its
// turn (the turn's lines but its result) and the turn stays open, while the process answers
// as Claude does. A message sent meanwhile joins the turn. An interrupt ends it with the result
// held back, as the user's Stop does.
//
// Turns Claude starts by itself (a background shell or agent ended while the thread was
// idle): with CF_FAKE_CLAUDE_UNPROMPTED=<dir>, only the first turn waits for a user
// message; turn n (2, 3, …) replays once the file <dir>/turn-<n> exists, and pauses
// before its first system/init line until <dir>/turn-<n>.init exists. Both waits end
// when stdin closes (the rest of the turn is then dropped, as a killed claude would).
//
// Queued messages: cancel_async_message writes a command_lifecycle "cancelled" for the
// message, then answers {"cancelled":true}, the order Claude Code 2.1.284 writes them in
// (claudestream/testdata/cancel-queued.wire.jsonl). With CF_FAKE_CLAUDE_CANCEL=late it
// answers {"cancelled":false} and writes nothing else: Claude had read the message.
//
// A turn on the way out: with CF_FAKE_CLAUDE_CLOSE_TURN (a duration) the next turn replays
// that long after stdin closes, as real Claude does while a background agent it waits for
// ends (it outlives stdin by up to the daemon's CloseTimeout), before any
// CF_FAKE_CLAUDE_EXIT_DELAY.
package fakeclaude

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// Env is the environment variable naming the capture to replay.
const Env = "CF_FAKE_CLAUDE"

// Spawn is what a fake claude process recorded about itself (CF_FAKE_CLAUDE_SPAWN).
type Spawn struct {
	Argv []string `json:"argv"`
	Cwd  string   `json:"cwd"`
	Env  []string `json:"env"`
}

// InitCommands reads the initialize reply's commands from a capture like
// claudestream/testdata/commands.jsonl (CF_FAKE_CLAUDE_COMMANDS); "" is none.
func InitCommands(path string) (json.RawMessage, error) {
	if path == "" {
		return json.RawMessage(`[]`), nil
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	for _, l := range strings.Split(string(data), "\n") {
		var m struct {
			Type     string `json:"type"`
			Response struct {
				Response struct {
					Commands json.RawMessage `json:"commands"`
				} `json:"response"`
			} `json:"response"`
		}
		if json.Unmarshal([]byte(l), &m) == nil && m.Type == "control_response" && m.Response.Response.Commands != nil {
			return m.Response.Response.Commands, nil
		}
	}
	return nil, fmt.Errorf("%s has no initialize reply with commands", path)
}

// Turns splits a capture into turns, dropping what the fake makes itself (the
// initialize response) and what belongs to the daemon's side.
func Turns(path string) ([][]string, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var turns [][]string
	var cur []string
	for _, l := range strings.Split(string(data), "\n") {
		if strings.TrimSpace(l) == "" {
			continue
		}
		var head struct {
			Type     string `json:"type"`
			Response struct {
				RequestID string `json:"request_id"`
			} `json:"response"`
		}
		_ = json.Unmarshal([]byte(l), &head)
		if head.Type == "control_response" {
			continue // responses to the capture's own requests
		}
		cur = append(cur, l)
		if head.Type == "result" {
			turns = append(turns, cur)
			cur = nil
		}
	}
	if len(cur) > 0 {
		turns = append(turns, cur)
	}
	return turns, nil
}

// Run replays fixture on stdin/stdout until stdin closes and returns the exit code.
func Run(fixture string) int {
	pid := strconv.Itoa(os.Getpid())
	sigs := make(chan os.Signal, 1)
	signal.Notify(sigs, syscall.SIGUSR1, syscall.SIGUSR2)
	go func() {
		code := 0
		if <-sigs == syscall.SIGUSR2 {
			code = 1
		}
		fmt.Fprintf(os.Stderr, "fake claude: exit %d\n", code)
		os.Exit(code)
	}()
	if p := os.Getenv("CF_FAKE_CLAUDE_ARGV"); p != "" {
		b, _ := json.Marshal(os.Args)
		_ = os.WriteFile(p, b, 0o600)
		_ = os.WriteFile(p+"."+pid, b, 0o600)
	}
	if dir := os.Getenv("CF_FAKE_CLAUDE_SPAWN"); dir != "" {
		cwd, _ := os.Getwd()
		b, _ := json.Marshal(Spawn{Argv: os.Args, Cwd: cwd, Env: os.Environ()})
		// Written whole, then renamed: a reader never sees a partial record.
		tmp := filepath.Join(dir, pid+".tmp")
		if os.WriteFile(tmp, b, 0o600) == nil {
			_ = os.Rename(tmp, filepath.Join(dir, pid+".json"))
		}
	}
	if f := os.Getenv("CF_FAKE_CLAUDE_REFUSE_FLAG"); f != "" && slices.Contains(os.Args, f) {
		fmt.Fprintln(os.Stderr, "fake claude: unknown option "+f)
		return 1
	}
	resumeExit, resumeHang := os.Getenv("CF_FAKE_CLAUDE_RESUME_EXIT"), os.Getenv("CF_FAKE_CLAUDE_RESUME_HANG") != ""
	resumeFails := (resumeExit != "" || resumeHang) && slices.Contains(os.Args, "--resume") && fakeOnce()
	if resumeFails && resumeExit != "" {
		fmt.Fprintln(os.Stderr, "fake claude: cannot resume")
		n, _ := strconv.Atoi(resumeExit)
		return n
	}
	if p := os.Getenv("CF_FAKE_CLAUDE_RESUME_FIXTURE"); p != "" && slices.Contains(os.Args, "--resume") {
		fixture = p
	}
	turns, err := Turns(fixture)
	if err != nil {
		fmt.Fprintln(os.Stderr, "fake claude:", err)
		return 2
	}
	var logf, ownLog *os.File
	if p := os.Getenv("CF_FAKE_CLAUDE_LOG"); p != "" {
		logf, _ = os.OpenFile(p, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
		ownLog, _ = os.OpenFile(p+"."+pid, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	}
	mcp, err := newFakeMcp(os.Getenv("CF_FAKE_CLAUDE_MCP"))
	if err != nil {
		fmt.Fprintln(os.Stderr, "fake claude:", err)
		return 2
	}
	commands, err := InitCommands(os.Getenv("CF_FAKE_CLAUDE_COMMANDS"))
	if err != nil {
		fmt.Fprintln(os.Stderr, "fake claude:", err)
		return 2
	}
	echoBefore, echoAfter, err := SetCwdEcho(os.Getenv("CF_FAKE_CLAUDE_SET_CWD_ECHO"))
	if err != nil {
		fmt.Fprintln(os.Stderr, "fake claude:", err)
		return 2
	}
	var outMu sync.Mutex
	write := func(line string) {
		outMu.Lock()
		defer outMu.Unlock()
		_, _ = os.Stdout.WriteString(line + "\n")
	}
	var mu sync.Mutex
	waiting := map[string]chan struct{}{}
	var replay sync.WaitGroup
	next := 0
	// held is the result of a turn that works on (CF_FAKE_CLAUDE_WORK_ON), until an interrupt.
	held := ""
	unprompted := os.Getenv("CF_FAKE_CLAUDE_UNPROMPTED")
	stdinClosed := make(chan struct{})
	// waitFile waits for path to exist; false once stdin closed.
	waitFile := func(path string) bool {
		for {
			if _, err := os.Stat(path); err == nil {
				return true
			}
			select {
			case <-stdinClosed:
				return false
			case <-time.After(5 * time.Millisecond):
			}
		}
	}
	// play writes a turn's lines, stopping at each can_use_tool until the daemon answers
	// and, with initGate, before the first system/init until that file exists. False when
	// stdin closed at the gate.
	play := func(turn []string, initGate string) bool {
		for _, l := range turn {
			var req struct {
				Type      string `json:"type"`
				Subtype   string `json:"subtype"`
				RequestID string `json:"request_id"`
				Request   struct {
					Subtype string `json:"subtype"`
				} `json:"request"`
			}
			_ = json.Unmarshal([]byte(l), &req)
			if initGate != "" && req.Type == "system" && req.Subtype == "init" {
				if !waitFile(initGate) {
					return false
				}
				initGate = ""
			}
			var ch chan struct{}
			if req.Type == "control_request" && req.Request.Subtype == "can_use_tool" {
				ch = make(chan struct{})
				mu.Lock()
				waiting[req.RequestID] = ch
				mu.Unlock()
			}
			write(l)
			if ch != nil {
				<-ch
			}
		}
		return true
	}
	// queue (CF_FAKE_CLAUDE_QUEUE): a turn starts once the one before it ended.
	queue := os.Getenv("CF_FAKE_CLAUDE_QUEUE") != ""
	var lastTurn chan struct{}
	sc := bufio.NewScanner(os.Stdin)
	sc.Buffer(nil, 64<<20)
	for sc.Scan() {
		line := sc.Text()
		if logf != nil {
			_, _ = logf.WriteString(line + "\n")
			_, _ = ownLog.WriteString(line + "\n")
		}
		var m struct {
			Type      string         `json:"type"`
			UUID      string         `json:"uuid"`
			RequestID string         `json:"request_id"`
			Request   map[string]any `json:"request"`
			Response  struct {
				RequestID string `json:"request_id"`
			} `json:"response"`
		}
		if err := json.Unmarshal([]byte(line), &m); err != nil {
			continue
		}
		switch m.Type {
		case "control_request":
			resp := map[string]any{"subtype": "success", "request_id": m.RequestID}
			switch m.Request["subtype"] {
			case "initialize":
				if resumeFails && resumeHang {
					continue // never answers: the daemon's handshake timeout ends it
				}
				if gate := os.Getenv("CF_FAKE_CLAUDE_INIT_GATE"); gate != "" {
					for {
						if _, err := os.Stat(gate); err == nil {
							break
						}
						time.Sleep(5 * time.Millisecond)
					}
				}
				resp["response"] = map[string]any{"pid": os.Getpid(), "current_permission_mode": "default", "commands": commands,
					"claude_code_version": os.Getenv("CF_FAKE_CLAUDE_VERSION")}
			case "set_cwd":
				if gate := os.Getenv("CF_FAKE_CLAUDE_SET_CWD_GATE"); gate != "" {
					for {
						if _, err := os.Stat(gate); err == nil {
							break
						}
						time.Sleep(5 * time.Millisecond)
					}
				}
				if msg := os.Getenv("CF_FAKE_CLAUDE_SET_CWD_ERROR"); msg != "" {
					resp = map[string]any{"subtype": "error", "request_id": m.RequestID, "error": msg}
					break
				}
				resp["response"] = map[string]any{"status": "ok", "cwd": m.Request["path"], "changed": true, "transcript_relocated": true}
				if msg := os.Getenv("CF_FAKE_CLAUDE_SET_CWD_REFUSE"); msg != "" {
					resp["response"] = map[string]any{"status": "error", "message": msg}
				}
				if os.Getenv("CF_FAKE_CLAUDE_SET_CWD_NEEDS_TRUST") != "" {
					resp["response"] = map[string]any{"status": "needs_trust"}
				}
				if p := os.Getenv("CF_FAKE_CLAUDE_SET_CWD_TRUST_ONCE"); p != "" {
					if _, err := os.Stat(p); err != nil {
						_ = os.WriteFile(p, nil, 0o644)
						resp["response"] = map[string]any{"status": "needs_trust"}
					}
				}
			case "mcp_status":
				resp["response"] = map[string]any{"mcpServers": mcp.servers()}
			case "mcp_reconnect":
				name, _ := m.Request["serverName"].(string)
				if msg := mcp.reconnect(name); msg != "" {
					resp = map[string]any{"subtype": "error", "request_id": m.RequestID, "error": msg}
				}
			case "cancel_async_message":
				if os.Getenv("CF_FAKE_CLAUDE_CANCEL") == "late" {
					resp["response"] = map[string]any{"cancelled": false}
					break
				}
				uuid, _ := m.Request["message_uuid"].(string)
				b, _ := json.Marshal(map[string]any{"type": "command_lifecycle", "command_uuid": uuid, "state": "cancelled"})
				write(string(b))
				resp["response"] = map[string]any{"cancelled": true}
			case "interrupt":
				// Claude withdraws what it asked: the capture carries on (its own
				// control_cancel_request follows the can_use_tool).
				mu.Lock()
				for id, ch := range waiting {
					close(ch)
					delete(waiting, id)
				}
				mu.Unlock()
			}
			r, _ := resp["response"].(map[string]any)
			// The turn that works on ends after the interrupt's answer, as Claude ends it.
			ended := ""
			if m.Request["subtype"] == "interrupt" {
				ended, held = held, ""
			}
			echo := m.Request["subtype"] == "set_cwd" && r["status"] == "ok"
			if echo {
				for _, l := range echoBefore {
					write(l)
				}
			}
			b, _ := json.Marshal(map[string]any{"type": "control_response", "response": resp})
			write(string(b))
			if echo {
				for _, l := range echoAfter {
					write(l)
				}
			}
			if ended != "" {
				write(ended)
			}
		case "control_response":
			mu.Lock()
			if ch, ok := waiting[m.Response.RequestID]; ok {
				close(ch)
				delete(waiting, m.Response.RequestID)
			}
			mu.Unlock()
		case "user":
			// A message sent while the turn works on joins it rather than ending it.
			if held != "" {
				continue
			}
			if next >= len(turns) || (unprompted != "" && next > 0) {
				continue
			}
			if os.Getenv("CF_FAKE_CLAUDE_WORK_ON") != "" && next == 0 {
				if turn := turns[0]; len(turn) > 0 {
					play(turn[:len(turn)-1], "")
					held = turn[len(turn)-1]
				}
				next++
				continue
			}
			if os.Getenv("CF_FAKE_CLAUDE_STALL") != "" {
				if turn := turns[next]; len(turn) > 0 {
					play(turn[:len(turn)-1], "")
				}
				signal.Ignore(syscall.SIGTERM)
				for {
					time.Sleep(time.Hour)
				}
			}
			turn, first := turns[next], next == 0
			next++
			replay.Add(1)
			prev, done := lastTurn, make(chan struct{})
			lastTurn = done
			lifecycle := func(state string) {
				if queue && m.UUID != "" {
					b, _ := json.Marshal(map[string]any{"type": "command_lifecycle", "command_uuid": m.UUID, "state": state})
					write(string(b))
				}
			}
			lifecycle("queued")
			go func() {
				defer replay.Done()
				defer close(done)
				if queue && prev != nil {
					<-prev
				}
				lifecycle("started")
				play(turn, "")
				lifecycle("completed")
				if unprompted == "" || !first {
					return
				}
				for n := 2; n <= len(turns); n++ {
					gate := filepath.Join(unprompted, "turn-"+strconv.Itoa(n))
					if !waitFile(gate) || !play(turns[n-1], gate+".init") {
						return
					}
				}
			}()
		}
	}
	close(stdinClosed)
	// stdin closed: nobody will answer a pending request.
	mu.Lock()
	for id, ch := range waiting {
		close(ch)
		delete(waiting, id)
	}
	mu.Unlock()
	replay.Wait()
	if d, err := time.ParseDuration(os.Getenv("CF_FAKE_CLAUDE_CLOSE_TURN")); err == nil && next < len(turns) {
		time.Sleep(d)
		play(turns[next], "")
	}
	if d, err := time.ParseDuration(os.Getenv("CF_FAKE_CLAUDE_EXIT_DELAY")); err == nil {
		time.Sleep(d)
	}
	if dir := os.Getenv("CF_FAKE_CLAUDE_EXIT_GATE"); dir != "" {
		_ = os.WriteFile(filepath.Join(dir, strconv.Itoa(os.Getpid())), nil, 0o600)
		for {
			if _, err := os.Stat(filepath.Join(dir, "open")); err == nil {
				break
			}
			time.Sleep(5 * time.Millisecond)
		}
	}
	return 0
}

// fakeOnce reports whether this process takes a one-time failure: always without
// CF_FAKE_CLAUDE_ONCE, else only the first process to create its file.
func fakeOnce() bool {
	p := os.Getenv("CF_FAKE_CLAUDE_ONCE")
	if p == "" {
		return true
	}
	f, err := os.OpenFile(p, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return false
	}
	_ = f.Close()
	return true
}

// fakeMcp is the fake's MCP servers (CF_FAKE_CLAUDE_MCP).
type fakeMcp struct {
	mu     sync.Mutex
	now    []map[string]any
	latest map[string]map[string]any
	// empty and pending count down the answers still to list no servers, then every
	// server pending (CF_FAKE_CLAUDE_MCP_EMPTY, CF_FAKE_CLAUDE_MCP_PENDING).
	empty, pending int
}

func newFakeMcp(path string) (*fakeMcp, error) {
	f := &fakeMcp{latest: map[string]map[string]any{}}
	f.empty, _ = strconv.Atoi(os.Getenv("CF_FAKE_CLAUDE_MCP_EMPTY"))
	f.pending, _ = strconv.Atoi(os.Getenv("CF_FAKE_CLAUDE_MCP_PENDING"))
	if path == "" {
		return f, nil
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var replies [][]map[string]any
	for _, l := range strings.Split(string(data), "\n") {
		var m struct {
			Response struct {
				Response struct {
					McpServers []map[string]any `json:"mcpServers"`
				} `json:"response"`
			} `json:"response"`
		}
		if json.Unmarshal([]byte(l), &m) == nil && m.Response.Response.McpServers != nil {
			replies = append(replies, m.Response.Response.McpServers)
		}
	}
	if len(replies) == 0 {
		return nil, fmt.Errorf("%s has no mcp_status reply", path)
	}
	f.now = replies[0]
	for _, s := range replies[len(replies)-1] {
		f.latest[s["name"].(string)] = s
	}
	return f, nil
}

func (f *fakeMcp) servers() []map[string]any {
	f.mu.Lock()
	defer f.mu.Unlock()
	switch {
	case f.empty > 0: // still starting them all
		f.empty--
		return []map[string]any{}
	case f.pending > 0: // connecting: only what the configuration says
		f.pending--
		out := make([]map[string]any, 0, len(f.now))
		for _, s := range f.now {
			out = append(out, map[string]any{"name": s["name"], "status": "pending", "config": s["config"], "scope": s["scope"], "source": s["source"]})
		}
		return out
	}
	return slices.Clone(f.now)
}

// reconnect returns the error Claude would answer, "" for success.
func (f *fakeMcp) reconnect(name string) string {
	f.mu.Lock()
	defer f.mu.Unlock()
	i := slices.IndexFunc(f.now, func(s map[string]any) bool { return s["name"] == name })
	if i < 0 {
		return "Server not found: " + name
	}
	if to, ok := f.latest[name]; ok && to["status"] != f.now[i]["status"] {
		f.now[i] = to
		return ""
	}
	if msg, _ := f.now[i]["error"].(string); msg != "" {
		return msg
	}
	return ""
}

// SetCwdEcho splits a capture of a set_cwd's echo (CF_FAKE_CLAUDE_SET_CWD_ECHO) at its
// control_response: the lines Claude writes before its answer and after it. "" is none.
func SetCwdEcho(path string) (before, after []string, err error) {
	if path == "" {
		return nil, nil, nil
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, nil, err
	}
	answered := false
	for _, l := range strings.Split(string(data), "\n") {
		var head struct {
			Type string `json:"type"`
		}
		switch {
		case strings.TrimSpace(l) == "":
		case json.Unmarshal([]byte(l), &head) == nil && head.Type == "control_response":
			answered = true
		case answered:
			after = append(after, l)
		default:
			before = append(before, l)
		}
	}
	if !answered {
		return nil, nil, fmt.Errorf("%s has no set_cwd answer", path)
	}
	return before, after, nil
}
