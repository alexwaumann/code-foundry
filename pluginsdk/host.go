package pluginsdk

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"slices"
	"sync"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// Host is the plugin's handle on Code Foundry. Every method is one protocol call over
// stdio. Every installed plugin may use all of it.
type Host struct {
	conn *hostkit.Conn
	log  *slog.Logger

	mu   sync.Mutex
	init hostkit.InitializeParams
}

func newHost(conn *hostkit.Conn) *Host {
	h := &Host{conn: conn}
	h.log = slog.New(&logHandler{conn: conn, level: slog.LevelDebug})
	return h
}

func (h *Host) setInit(p hostkit.InitializeParams) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.init = p
}

func (h *Host) info() hostkit.InitializeParams {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.init
}

// Name is the plugin's name.
func (h *Host) Name() string { return h.info().Plugin.Name }

// Dir is the plugin's package directory.
func (h *Host) Dir() string { return h.info().Plugin.Dir }

// DataDir is the plugin's own state directory (0700), kept across updates.
func (h *Host) DataDir() string { return h.info().Plugin.DataDir }

// Dev reports whether the plugin runs in dev mode (plugin dev).
func (h *Host) Dev() bool { return h.info().Plugin.Dev }

// HostVersion is the Code Foundry version.
func (h *Host) HostVersion() string { return h.info().Host.Version }

// HasCapability reports whether the host announced a capability: what it can do that not
// every host of this ProtocolVersion can.
func (h *Host) HasCapability(c string) bool {
	return slices.Contains(h.info().Host.Capabilities, c)
}

// Log returns a logger whose records go to the plugin's log in Code Foundry
// (`code-foundry plugin logs <name>`).
func (h *Host) Log() *slog.Logger { return h.log }

// Every method below that is one call of the protocol takes the call's params struct and
// returns its result struct, so either can gain a field without another method.

// notify sends a notification: the host answers none, and a refusal is in the plugin's log.
func (h *Host) notify(ctx context.Context, method string, params any) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	return h.conn.Notify(method, params)
}

// Invoke runs a Code Foundry command as the plugin: thread.send with Args {"text": "…"} and
// Context UiContext{ThreadID: id}. Every command but those that manage plugins is the
// plugin's to run.
//
// Confirm says what becomes of the question that a command may ask the user first. Left out,
// such a command fails with CodeConfirmationRequired. With ConfirmAsk the app asks the
// command's question: the result comes at once with Asked, and the command runs when the
// user says yes. A plugin that has to know follows what the command changes with Watch
// (thread.list for thread.archive): nothing tells it of a user who says no. A command with a
// dialog of its own (pr.merge) asks in that dialog instead, and the call waits for the user:
// the command's result, or an error whose data code is "declined" when they closed it. Without
// an app window it fails as without Confirm. ConfirmYes says yes, as the CLI's --yes does: only for
// what the user has clearly chosen already, such as a button that says "Merge now".
func (h *Host) Invoke(ctx context.Context, p InvokeParams) (InvokeResult, error) {
	var res InvokeResult
	err := h.conn.Call(ctx, hostkit.MethodHostInvoke, p, &res)
	return res, err
}

// SetContext sets a predicate fact the host's when clauses read as <plugin>.<key>
// (p.Key without the plugin's name), globally or, with Thread or Project, for one
// thread or project: a clause reads the thread's fact first, then the project's, then the
// global one. Value is a string, bool, number, list of those, or nil, which
// removes it. Facts last until the plugin exits.
func (h *Host) SetContext(ctx context.Context, p ContextParams) error {
	if v, ok := p.Value.([]string); ok && v == nil {
		p.Value = []string{} // an empty list, not the null that removes the fact
	}
	return h.notify(ctx, hostkit.MethodContextSet, p)
}

// SetEnvironment pushes the plugin's contribution to new Claude sessions. Push it again
// whenever it changes; an empty Environment withdraws it.
func (h *Host) SetEnvironment(ctx context.Context, env Environment) (EnvironmentResult, error) {
	var res EnvironmentResult
	err := h.conn.Call(ctx, hostkit.MethodSetEnvironment, env, &res)
	return res, err
}

// Toast shows a short message in the app's toaster: in every window or, with Instance, only
// to whoever has that surface instance on screen (not inside the panel: a message that
// should stay belongs in the page).
func (h *Host) Toast(ctx context.Context, p ToastParams) error {
	return h.notify(ctx, hostkit.MethodViewToast, p)
}

// CreateThread makes a Claude thread the plugin owns: hidden from the user's thread list,
// archived when the plugin is disabled or uninstalled. To show it in a tab, Invoke
// thread.open with its id. It runs like any thread: a message starts its Claude, which stops
// again once its prompt cache expires, and its cost counts.
func (h *Host) CreateThread(ctx context.Context, p ThreadCreateParams) (ThreadCreateResult, error) {
	var res ThreadCreateResult
	err := h.conn.Call(ctx, hostkit.MethodThreadCreate, p, &res)
	return res, err
}

// SendThread sends a message to one of the plugin's threads (starting its Claude when
// it is stopped). To write to the user's own thread instead, Invoke thread.send with
// its id.
func (h *Host) SendThread(ctx context.Context, p ThreadSendParams) error {
	return h.conn.Call(ctx, hostkit.MethodThreadSend, p, nil)
}

// ArchiveThread archives one of the plugin's threads (its Claude stops). A later
// SendThread brings it back.
func (h *Host) ArchiveThread(ctx context.Context, p ThreadRef) error {
	return h.conn.Call(ctx, hostkit.MethodThreadArchive, p, nil)
}

// Threads lists the plugin's threads, archived ones included, oldest first.
func (h *Host) Threads(ctx context.Context) ([]PluginThread, error) {
	var res []PluginThread
	if err := h.conn.Call(ctx, hostkit.MethodThreadList, struct{}{}, &res); err != nil {
		return nil, err
	}
	return res, nil
}

// CreateTerminal starts a terminal the plugin owns. To show it in a tab, Invoke terminal.open
// with its id. It is closed when the plugin is disabled or uninstalled and does not outlive
// the daemon.
func (h *Host) CreateTerminal(ctx context.Context, p TerminalCreateParams) (TerminalCreateResult, error) {
	var res TerminalCreateResult
	err := h.conn.Call(ctx, hostkit.MethodTerminalCreate, p, &res)
	return res, err
}

// CloseTerminal kills one of the plugin's terminals and forgets it.
func (h *Host) CloseTerminal(ctx context.Context, p TerminalRef) error {
	return h.conn.Call(ctx, hostkit.MethodTerminalClose, p, nil)
}

// ReadTerminal returns the plain text on one of the plugin's terminals' screen or, with
// Scrollback, the whole output that the terminal kept: its scrollback, then its screen,
// oldest line first. Read it when Plugin.OnTerminalExit says the run ended, or while it
// runs to show progress.
func (h *Host) ReadTerminal(ctx context.Context, p TerminalReadParams) (TerminalReadResult, error) {
	var res TerminalReadResult
	err := h.conn.Call(ctx, hostkit.MethodTerminalRead, p, &res)
	return res, err
}

// Terminals lists the plugin's terminals.
func (h *Host) Terminals(ctx context.Context) ([]PluginTerminal, error) {
	var res []PluginTerminal
	if err := h.conn.Call(ctx, hostkit.MethodTerminalList, struct{}{}, &res); err != nil {
		return nil, err
	}
	return res, nil
}

// Secrets is the plugin's namespace in the host's secret store (the user's Keychain).
// Values travel host → plugin only; the host never logs or shows them.
func (h *Host) Secrets() Secrets { return Secrets{h: h} }

// Secrets reads and writes the plugin's secrets.
type Secrets struct{ h *Host }

// Get returns a secret's value and whether it is set.
func (s Secrets) Get(ctx context.Context, key string) (string, bool, error) {
	var res hostkit.SecretGetResult
	if err := s.h.conn.Call(ctx, hostkit.MethodSecretGet, hostkit.SecretKeyParams{Key: key}, &res); err != nil {
		return "", false, err
	}
	return res.Value, res.Found, nil
}

// Set stores a secret (non-empty; Delete removes one).
func (s Secrets) Set(ctx context.Context, key, value string) error {
	return s.h.conn.Call(ctx, hostkit.MethodSecretSet, hostkit.SecretSetParams{Key: key, Value: value}, nil)
}

// Delete removes a secret; removing an unset one is not an error.
func (s Secrets) Delete(ctx context.Context, key string) error {
	return s.h.conn.Call(ctx, hostkit.MethodSecretDelete, hostkit.SecretKeyParams{Key: key}, nil)
}

// List returns the stored secrets' names and when they were set.
func (s Secrets) List(ctx context.Context) ([]SecretInfo, error) {
	var res []SecretInfo
	if err := s.h.conn.Call(ctx, hostkit.MethodSecretList, struct{}{}, &res); err != nil {
		return nil, err
	}
	return res, nil
}

// logHandler sends slog records as log notifications.
type logHandler struct {
	conn   *hostkit.Conn
	level  slog.Level
	attrs  []slog.Attr
	groups []string
}

func (l *logHandler) Enabled(_ context.Context, lv slog.Level) bool { return lv >= l.level }

func (l *logHandler) Handle(_ context.Context, r slog.Record) error {
	attrs := map[string]any{}
	prefix := ""
	for _, g := range l.groups {
		prefix += g + "."
	}
	for _, a := range l.attrs {
		flatten(attrs, "", a)
	}
	r.Attrs(func(a slog.Attr) bool {
		flatten(attrs, prefix, a)
		return true
	})
	p := LogParams{Level: levelName(r.Level), Msg: r.Message}
	if len(attrs) > 0 {
		p.Attrs = attrs
	}
	if err := l.conn.Notify(hostkit.MethodLog, p); err != nil {
		// The host is gone or not reading: stderr still reaches the plugin's log file.
		fmt.Fprintf(os.Stderr, "%s %s %v\n", p.Level, p.Msg, attrs)
	}
	return nil
}

func flatten(out map[string]any, prefix string, a slog.Attr) {
	v := a.Value.Resolve()
	if v.Kind() == slog.KindGroup {
		for _, g := range v.Group() {
			flatten(out, prefix+a.Key+".", g)
		}
		return
	}
	switch v.Kind() {
	case slog.KindString:
		out[prefix+a.Key] = v.String()
	case slog.KindInt64:
		out[prefix+a.Key] = v.Int64()
	case slog.KindUint64:
		out[prefix+a.Key] = v.Uint64()
	case slog.KindFloat64:
		out[prefix+a.Key] = v.Float64()
	case slog.KindBool:
		out[prefix+a.Key] = v.Bool()
	default:
		out[prefix+a.Key] = v.String()
	}
}

func levelName(l slog.Level) pageapi.PluginLogLevel {
	switch {
	case l >= slog.LevelError:
		return "error"
	case l >= slog.LevelWarn:
		return "warning"
	case l >= slog.LevelInfo:
		return "info"
	default:
		return "debug"
	}
}

func (l *logHandler) WithAttrs(attrs []slog.Attr) slog.Handler {
	n := *l
	prefix := ""
	for _, g := range l.groups {
		prefix += g + "."
	}
	n.attrs = slices.Clone(l.attrs)
	for _, a := range attrs {
		a.Key = prefix + a.Key
		n.attrs = append(n.attrs, a)
	}
	return &n
}

func (l *logHandler) WithGroup(name string) slog.Handler {
	if name == "" {
		return l
	}
	n := *l
	n.groups = append(slices.Clone(l.groups), name)
	return &n
}
