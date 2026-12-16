package thread

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/alexwaumann/code-foundry/internal/claudestream"
)

// Nothing of the store uses the database once Shutdown has returned: the daemon closes it
// next. These tests run on synctest's clock, whose Wait returns only when every other
// goroutine is blocked: whether Shutdown returned with work still to do is then a fact, on
// a slow machine too.

// fakeConn is a Claude connection without a process, whose requests answer gets (its
// control_request's request); false leaves one unanswered.
func fakeConn(t *testing.T, answer func(req map[string]any) (any, bool)) *claudestream.Conn {
	t.Helper()
	outR, outW := io.Pipe()
	inR, inW := io.Pipe()
	c := claudestream.NewConn(outR, inW, claudestream.Options{Log: slog.New(slog.DiscardHandler)})
	t.Cleanup(func() {
		c.Close()
		_ = outW.Close()
		_ = inR.Close()
	})
	go func() {
		sc := bufio.NewScanner(inR)
		for sc.Scan() {
			var m struct {
				ID      string         `json:"request_id"`
				Request map[string]any `json:"request"`
			}
			if json.Unmarshal(sc.Bytes(), &m) != nil {
				continue
			}
			res, ok := answer(m.Request)
			if !ok {
				continue
			}
			b, _ := json.Marshal(map[string]any{"type": "control_response",
				"response": map[string]any{"subtype": "success", "request_id": m.ID, "response": res}})
			if _, err := outW.Write(append(b, '\n')); err != nil {
				return
			}
		}
	}()
	return c
}

// stoppedEnv is an env with one stopped thread, s-1, and its log. The thread's checkouts are
// recorded, so that its store fills in nothing as it starts (startBackfill): that writes under
// the store's lock, and SQLite would have it sleep while another write goes on. The clock here
// does not move while Shutdown waits for a lock, so the sleep would never end.
func stoppedEnv(t *testing.T, mutate ...func(*Options)) (*env, *threadLog) {
	t.Helper()
	e := newEnv(t, mutate...)
	now := time.Now()
	if err := saveThread(e.ctx(), e.m.opts.DB, Thread{ID: "s-1", Name: "one", ProjectID: "r1", WorktreePath: e.wt,
		CheckoutPaths: map[string]string{"r1": e.wt}, State: StateDisconnected, Status: StatusIdle, BudgetUSD: 1, CreatedAt: now, LastActivityAt: now}); err != nil {
		t.Fatal(err)
	}
	e.restart(mutate...)
	log, err := e.m.thread(e.ctx(), "s-1")
	if err != nil {
		t.Fatal(err)
	}
	return e, log
}

// fakeRunner is a runner of s-1 on conn, its run goroutine being the test's. save is its
// items' save.
func fakeRunner(e *env, log *threadLog, conn *claudestream.Conn, save func(Item)) *runner {
	r := newRunner(e.m, "s-1", e.wt, launch{})
	r.state = StateConnected
	r.st = &streamState{conn: conn, log: log, sd: &streamStatus{started: true, busy: true}, initialized: true,
		proj: newProjector(itemWriter{log: log, save: save}, runningTotals{})}
	return r
}

// gate holds who passes until it is opened, and says when one waits.
type gate struct{ at, open chan struct{} }

func newGate() *gate { return &gate{at: make(chan struct{}, 16), open: make(chan struct{})} }

func (g *gate) pass() {
	g.at <- struct{}{}
	<-g.open
}

// logGate is a log handler that holds the goroutine that logs msg.
type logGate struct {
	slog.Handler
	msg string
	g   *gate
}

func (h logGate) Enabled(context.Context, slog.Level) bool { return true }
func (h logGate) WithAttrs([]slog.Attr) slog.Handler       { return h }
func (h logGate) Handle(_ context.Context, r slog.Record) error {
	if r.Message == h.msg {
		h.g.pass()
	}
	return nil
}

func TestShutdownWaitsForWhatStillSaves(t *testing.T) {
	t.Parallel()
	pending := map[string]any{"mcpServers": []any{map[string]any{"name": "docs", "status": "pending"}}}
	mcp := func(map[string]any) (any, bool) { return pending, true }
	cancelled := func(req map[string]any) (any, bool) { return map[string]any{"cancelled": true}, true }
	queued := func(log *threadLog) {
		itemWriter{log: log, save: func(Item) {}}.add(Item{ID: "q", Kind: KindUserMessage, Text: "next", Queued: true})
	}
	const withdrawn = "passed-up question withdrawn"
	tests := []struct {
		name string
		// start leaves a goroutine of the store at g, with its save or its last step to do.
		start func(t *testing.T, e *env, log *threadLog, g *gate)
	}{
		{"a turn's MCP check", func(t *testing.T, e *env, log *threadLog, g *gate) {
			save := log.saveMcp
			log.saveMcp = func(s *McpStatus) { g.pass(); save(s) }
			fakeRunner(e, log, fakeConn(t, mcp), nil).checkMcp(nil)
		}},
		{"an MCP poll", func(t *testing.T, e *env, log *threadLog, g *gate) {
			save := log.saveMcp
			log.saveMcp = func(s *McpStatus) { g.pass(); save(s) }
			c := mcpCheck{conn: fakeConn(t, mcp), log: log, id: "s-1"}
			e.m.settleMcp(c, &McpStatus{Servers: []McpServer{{Name: "docs", Status: McpPending}}}, false)
		}},
		{"a restart's held messages", func(t *testing.T, e *env, log *threadLog, g *gate) {
			queued(log)
			fakeRunner(e, log, fakeConn(t, cancelled), func(it Item) { g.pass(); e.m.saveItem("s-1", it) }).interruptForRestart()
		}},
		{"a close's held messages", func(t *testing.T, e *env, log *threadLog, g *gate) {
			queued(log)
			fakeRunner(e, log, fakeConn(t, cancelled), func(it Item) { g.pass(); e.m.saveItem("s-1", it) }).beginClose()
		}},
		{"a budget stop's held messages", func(t *testing.T, e *env, log *threadLog, g *gate) {
			queued(log)
			e.m.update("s-1", false, func(r *record) {
				r.s.Usage = []UsageBucket{{Model: "claude-opus-5-5", Output: 10_000_000}} // over its 1 USD
			})
			r := fakeRunner(e, log, fakeConn(t, cancelled), func(it Item) {
				if it.Kind == KindUserMessage { // not the runner's own note
					g.pass()
				}
				e.m.saveItem("s-1", it)
			})
			r.checkBudget()
		}},
		{"a withdrawn pass-up", func(_ *testing.T, e *env, _ *threadLog, _ *gate) {
			e.m.mu.Lock()
			e.m.passUps = map[string]*passUp{"up": {lead: "s-1", worker: "s-2", reqID: "up", itemID: "question-up", kind: PassUpQuestion, workerReq: "r"}}
			e.m.mu.Unlock()
			e.m.anyPassUps.Store(true)
			e.m.requestSettled("s-2", Item{Kind: KindQuestion, Request: &Request{RequestID: "r", State: RequestCancelled}})
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			synctest.Test(t, func(t *testing.T) {
				g := newGate()
				e, log := stoppedEnv(t, func(o *Options) { o.Log = slog.New(logGate{msg: withdrawn, g: g}) })
				tt.start(t, e, log, g)
				<-g.at
				returned := make(chan error, 1)
				go func() { returned <- e.m.Shutdown(context.Background()) }()
				synctest.Wait()
				select {
				case err := <-returned:
					t.Errorf("Shutdown returned (%v) with a save still to do", err)
					close(g.open)
					synctest.Wait()
					return
				default:
				}
				close(g.open)
				if err := <-returned; err != nil {
					t.Errorf("Shutdown: %v", err)
				}
				if n := e.m.opts.DB.Stats().InUse; n != 0 {
					t.Errorf("%d connections in use after Shutdown", n)
				}
			})
		})
	}
}

// A Claude that never answers an MCP check, or a wait between two polls, does not hold
// Shutdown up, and none starts after it.
func TestShutdownEndsMcpChecks(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name  string
		start func(m *Manager, r *runner, c mcpCheck)
	}{
		{"a check not answered", func(_ *Manager, r *runner, _ mcpCheck) { r.checkMcp(nil) }},
		{"between two polls", func(m *Manager, _ *runner, c mcpCheck) {
			m.settleMcp(c, &McpStatus{Servers: []McpServer{{Name: "docs", Status: McpPending}}}, false)
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			synctest.Test(t, func(t *testing.T) {
				asked := make(chan string, 16)
				conn := fakeConn(t, func(req map[string]any) (any, bool) {
					asked <- req["subtype"].(string)
					return nil, false
				})
				var logs strings.Builder
				e, log := stoppedEnv(t, func(o *Options) { o.Log = slog.New(slog.NewTextHandler(&logs, nil)) })
				r, c := fakeRunner(e, log, conn, nil), mcpCheck{conn: conn, log: log, id: "s-1"}
				tt.start(e.m, r, c)
				synctest.Wait()
				start := time.Now()
				if err := e.m.Shutdown(context.Background()); err != nil {
					t.Fatal(err)
				}
				if d := time.Since(start); d != 0 {
					t.Errorf("Shutdown waited %s for Claude", d)
				}
				if strings.Contains(logs.String(), "check MCP servers") {
					t.Errorf("the stop is logged as a failed check:\n%s", logs.String())
				}
				before := len(asked)
				tt.start(e.m, r, c)
				time.Sleep(time.Minute)
				synctest.Wait()
				if n := len(asked) - before; n != 0 {
					t.Errorf("%d requests after Shutdown", n)
				}
			})
		})
	}
}

// Nor does one that never gives a queued message back: the runner's stop ends the
// connection, and the request with it.
func TestShutdownEndsHeldMessages(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		conn := fakeConn(t, func(map[string]any) (any, bool) { return nil, false })
		e, log := stoppedEnv(t)
		w := itemWriter{log: log, save: func(Item) {}}
		w.add(Item{ID: "q1", Kind: KindUserMessage, Text: "next", Queued: true})
		w.add(Item{ID: "q2", Kind: KindUserMessage, Text: "then", Queued: true})
		fakeRunner(e, log, conn, w.save).interruptForRestart()
		synctest.Wait()
		start, returned := time.Now(), make(chan error, 1)
		go func() { returned <- e.m.Shutdown(context.Background()) }()
		conn.Close() // as shutdown does at the end of a runner
		if err := <-returned; err != nil {
			t.Fatal(err)
		}
		if d := time.Since(start); d != 0 {
			t.Errorf("Shutdown waited %s for Claude", d)
		}
	})
}
