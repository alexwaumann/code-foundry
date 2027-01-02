package plugin

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"slices"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/pluginproto"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// hostMethod serves one plugin → host request.
type hostMethod func(a *actor, ctx context.Context, params json.RawMessage) (any, error)

// hostMethods are the requests this host serves, to every plugin that runs. Adding a
// method is a new entry (the other files add theirs in init), not a branch.
var hostMethods = map[string]hostMethod{
	hostkit.MethodHostInvoke:   (*actor).hostInvoke,
	hostkit.MethodSecretGet:    (*actor).secretGet,
	hostkit.MethodSecretSet:    (*actor).secretSet,
	hostkit.MethodSecretDelete: (*actor).secretDelete,
	hostkit.MethodSecretList:   (*actor).secretList,
}

// hostNotifications are the notifications this host serves.
var hostNotifications = map[string]func(a *actor, params json.RawMessage){
	hostkit.MethodLog: (*actor).logNotification,
}

// notServed answers a method whose backing this host was built without (no thread
// store behind thread/*, say: tests, or a host embedding the store without it).
func notServed(method string) error {
	return pluginsdk.NewError(pluginsdk.CodeMethodNotFound, "%s is not available in this Code Foundry", method)
}

// handle serves a plugin's request (on the Conn's goroutine for it). Its params are checked
// against the protocol's declaration first (pluginproto.CheckParams), the one place for every
// method, so no method takes a name it does not have as one left out.
func (a *actor) handle(ctx context.Context, method string, params json.RawMessage) (any, error) {
	serve, ok := hostMethods[method]
	if !ok {
		return nil, pluginsdk.NewError(pluginsdk.CodeMethodNotFound, "unknown method %q", method)
	}
	if err := pluginproto.CheckParams(method, params); err != nil {
		return nil, err
	}
	return serve(a, ctx, params)
}

// notify serves a plugin's notification. One whose params are not the protocol's is dropped,
// with a line in the plugin's log, since a notification has no answer to say so.
func (a *actor) notify(_ context.Context, method string, params json.RawMessage) {
	if fn, ok := hostNotifications[method]; ok {
		if err := pluginproto.CheckParams(method, params); err != nil {
			a.hostLogAt("warning", "dropped: %v", err)
			return
		}
		fn(a, params)
		return
	}
	a.mu.Lock()
	first := !a.ignored[method]
	if a.ignored != nil {
		a.ignored[method] = true
	}
	a.mu.Unlock()
	if !first {
		return
	}
	a.hostLog("ignored unknown notification %q", method)
}

// hostLog writes one of the daemon's own lines into the plugin's log.
func (a *actor) hostLog(format string, args ...any) { a.hostLogAt("", format, args...) }

// hostDebug writes a routine line (a successful host/invoke) into the
// plugin's log at debug: kept for `plugin logs`, tagged so it reads as noise.
func (a *actor) hostDebug(format string, args ...any) { a.hostLogAt("debug", format, args...) }

func (a *actor) hostLogAt(level, format string, args ...any) {
	a.mu.Lock()
	logs := a.logs
	a.mu.Unlock()
	if logs != nil {
		logs.add("host", level, fmt.Sprintf(format, args...))
	}
}

func decodeParams[T any](method string, params json.RawMessage) (T, error) {
	var v T
	if len(params) == 0 {
		return v, nil
	}
	if err := json.Unmarshal(params, &v); err != nil {
		return v, pluginsdk.NewError(pluginsdk.CodeInvalidParams, "%s: %v", method, err)
	}
	return v, nil
}

// maxEchoPerSecond bounds how many of a plugin's log lines reach the daemon log.
const maxEchoPerSecond = 100

// logNotification writes a log notification into the plugin's log and echoes it to the
// daemon's log (plugin=<name>, at its level, rate-limited).
func (a *actor) logNotification(params json.RawMessage) {
	p, err := decodeParams[pluginsdk.LogParams](hostkit.MethodLog, params)
	if err != nil {
		a.hostLog("bad log notification: %v", err)
		return
	}
	level := strings.ToLower(string(p.Level))
	if !slices.Contains([]string{"debug", "info", "warning", "error"}, level) {
		level = "info"
	}
	text := p.Msg
	if len(p.Attrs) > 0 {
		keys := make([]string, 0, len(p.Attrs))
		for k := range p.Attrs {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			text += fmt.Sprintf(" %s=%v", k, p.Attrs[k])
		}
	}
	a.mu.Lock()
	logs := a.logs
	a.mu.Unlock()
	if logs != nil {
		logs.add("log", level, text)
	}
	if a.echo.allow(a.m.opts.Now(), maxEchoPerSecond) {
		lv := map[string]slog.Level{"debug": slog.LevelDebug, "warning": slog.LevelWarn, "error": slog.LevelError}[level]
		a.m.log.Log(context.Background(), lv, p.Msg, "plugin", a.name, "plugin_log", text)
	}
}

// managementVerb reports whether name is one of the host's own plugin.* verbs, which a
// plugin may never run (enabling, consenting, reading other plugins' secrets).
func managementVerb(name string) bool {
	rest, ok := strings.CutPrefix(name, "plugin.")
	if !ok {
		return false
	}
	// Two-segment names always belong to the host. Adding plugin.clone
	// need not invalidate a package that already uses plugin.clone.show.*.
	verb, _, nested := strings.Cut(rest, ".")
	return !nested || hostkit.ReservedName(verb)
}

// hostInvoke runs a command for the plugin through the registry, as caller plugin:<name>.
// With confirm "yes" the plugin answers the command's question itself; what that leaves to ask
// fails as with "never". With "ask", a command that has a dialog of its own in the app (pr.merge's
// merge dialog) asks there, and the call answers with what the user did; any other question goes to
// the window's confirm dialog (askUser), and the call answers at once.
func (a *actor) hostInvoke(ctx context.Context, params json.RawMessage) (any, error) {
	p, err := decodeParams[pluginsdk.InvokeParams](hostkit.MethodHostInvoke, params)
	if err != nil {
		return nil, err
	}
	switch {
	case p.Command == "":
		return nil, pluginsdk.NewError(pluginsdk.CodeInvalidParams, "host/invoke: command is required")
	case managementVerb(p.Command):
		a.hostLog("refused host/invoke %s: plugins cannot run plugin management commands", p.Command)
		return nil, pluginsdk.NewError(pluginsdk.CodePermissionDenied, "permission denied: plugins cannot run %s", p.Command)
	}
	by := a.caller(p.Context)
	by.yes, by.backend = p.Confirm == pluginsdk.ConfirmYes, true
	if by.inDialog = p.Confirm == pluginsdk.ConfirmAsk; by.inDialog {
		// A command with a dialog of its own asks there, and the call waits for the user: the
		// plugin that stops first closes it, and the app says so.
		pl, _ := a.m.Snapshot().Plugin(a.name)
		ctx = command.WithDialogCaller(ctx, command.DialogCaller{Name: cmp.Or(pl.DisplayName(), a.name), Gone: a.stopCh})
	}
	res, err := a.m.invoke(ctx, by, p.Command, p.Args, false)
	if err != nil {
		asked, ok := a.askUser(err, p)
		if ok {
			return asked, nil
		}
		a.m.invokeFailed(by, p.Command, err)
		return nil, invokeError(err)
	}
	out := pluginsdk.InvokeResult{CommandResult: pluginsdk.CommandResult{Message: res.Message, ExitCode: res.ExitCode}}
	js, err := res.EncodeJSON()
	if err != nil {
		return nil, pluginsdk.NewError(pluginsdk.CodeInternal, "%v", err)
	}
	if js != "" {
		out.JSON = json.RawMessage(js)
	}
	return out, nil
}

// caller is the plugin as the one that runs a command, in the context of one of its tabs. What it
// does with no click of the user's is its own (command.Context.Plugin). Its program names its own
// context, so it shows what it did in no thread (PageThread); its page's tab does (CallFrontend).
func (a *actor) caller(in pluginsdk.UiContext) actionCaller {
	return actionCaller{actor: a, context: command.Context{
		ActiveThreadID: in.ThreadID, ActiveProjectID: in.ProjectID, ActiveWorktreePath: in.WorktreePath,
		ActiveTerminalID: in.TerminalID, ActiveWorkspaceID: in.WorkspaceID,
		Origin: command.OriginPlugin, Plugin: a.name,
	}}
}

// invoke is how a plugin and a page enter the registry. agreed: the user has said yes to the
// command's question in the app's window. by.yes is the caller's own, which answers less
// (command.Yes).
func (m *Manager) invoke(ctx context.Context, by actionCaller, name string, args map[string]string, agreed bool) (command.Result, error) {
	opts := []command.InvokeOption{command.Confirmed(agreed)}
	if by.yes {
		opts = append(opts, command.Yes(by.logged()))
	}
	if by.ask {
		opts = append(opts, command.Ask())
	}
	if by.pick {
		opts = append(opts, command.Pick())
	}
	if by.inDialog {
		opts = append(opts, command.InDialog())
	}
	// Who asks the user, in the app's dialogs and in a question (dialog.show): the plugin, which
	// has one question open at a time, and whose backend's question closes when it stops.
	switch {
	case by.actor != nil:
		ctx = command.PluginDialogCaller(ctx, by.actor.name, cmp.Or(by.name, m.shownName(by.actor.name)), by.actor.stopCh, by.backend)
		if done := m.userRun(by.actor.name); by.backend && done != nil {
			ctx = command.ForUserRun(ctx, done)
		}
	case by.ask || by.pick:
		ctx = command.NamedDialogCaller(ctx, by.name)
	}
	// Only the act that the user's click started may open the app's dialogs.
	uctx := by.context
	uctx.AfterClick = by.window
	res, err := m.opts.Commands.Invoke(ctx, uctx, name, args, opts...)
	if err != nil {
		return res, err
	}
	// A plugin sweeping (gh-actions asks pr.checks every few seconds) would fill the logs.
	m.log.Debug("command invoked", "caller", by.logged(), "command", name)
	switch {
	case by.actor == nil:
	case by.yes:
		by.actor.hostLog("host/invoke %s, with yes to its question", name)
	default:
		by.actor.hostDebug("host/invoke %s", name)
	}
	return res, nil
}

// shownName is the plugin's name as the user knows it, its id if it has no other.
func (m *Manager) shownName(id string) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	if e := m.entries[id]; e != nil {
		return cmp.Or(displayName(e.manifest), id)
	}
	return id
}

// invokeFailed logs an error of invoke that was not a question for the user after all.
func (m *Manager) invokeFailed(by actionCaller, name string, err error) {
	m.log.Info("command invoked", "caller", by.logged(), "command", name, "err", err)
	if by.actor != nil {
		by.actor.hostLog("host/invoke %s failed: %v", name, err)
	}
}

// logged is the caller in the daemon's log, which does not name a user's file.
func (by actionCaller) logged() string {
	if by.actor == nil {
		return "page"
	}
	return "plugin:" + by.actor.name
}

// invokeError maps a registry error to the protocol's codes.
func invokeError(err error) error {
	var ce *command.ConfirmError
	switch {
	case errors.As(err, &ce):
		e := pluginsdk.NewError(pluginsdk.CodeConfirmationRequired, "%s asks the user first: %s", ce.Command, strings.ReplaceAll(ce.Text(), "\n", " "))
		data := map[string]any{"message": ce.Message}
		if ce.Detail != "" {
			data["detail"] = ce.Detail
		}
		if len(ce.Args) > 0 {
			// A second question, that only these arguments answer.
			e.Message += fmt.Sprintf(" (yes does not answer this; the arguments %s do)", argWords(ce.Args))
			data["args"] = ce.Args
		}
		e.Data, _ = json.Marshal(data)
		return e
	case errors.Is(err, command.ErrUnknownCommand):
		return pluginsdk.NewError(pluginsdk.CodeNotFound, "%v", err)
	case errors.Is(err, command.ErrInvalidArgs):
		return pluginsdk.NewError(pluginsdk.CodeInvalidParams, "%v", err)
	case errors.Is(err, command.ErrUnavailable), errors.Is(err, command.ErrNotApplicable), errors.As(err, new(*pageapi.Error)):
		// The page's code goes in the data, as a read's does: whether a refusal may pass
		// (unavailable) or not (not-applicable), "declined" when the user closed the dialog that
		// the call opened (confirm "ask" of a command with a dialog of its own).
		return hostkit.DataError(CommandErrorCode(err), err.Error())
	default:
		return pluginsdk.NewError(pluginsdk.CodeInternal, "%v", err)
	}
}

// argWords is args as an error names them: "force=true".
func argWords(args map[string]string) string {
	out := make([]string, 0, len(args))
	for _, k := range slices.Sorted(maps.Keys(args)) {
		out = append(out, k+"="+args[k])
	}
	return strings.Join(out, " ")
}

func checkSecretKey(key string) error {
	if !secretKeyPattern.MatchString(key) {
		return pluginsdk.NewError(pluginsdk.CodeInvalidParams, "secret key %q must match %s", key, secretKeyPattern)
	}
	return nil
}

func (a *actor) secretGet(ctx context.Context, params json.RawMessage) (any, error) {
	p, err := decodeParams[hostkit.SecretKeyParams](hostkit.MethodSecretGet, params)
	if err != nil {
		return nil, err
	}
	if err := checkSecretKey(p.Key); err != nil {
		return nil, err
	}
	release, err := a.ownSecrets(ctx)
	if err != nil {
		return nil, err
	}
	defer release()
	v, ok, err := a.m.readSecretLocked(ctx, a.name, p.Key)
	if err != nil {
		return nil, pluginsdk.NewError(pluginsdk.CodeInternal, "%v", err)
	}
	return hostkit.SecretGetResult{Value: v, Found: ok}, nil
}

func (a *actor) secretSet(ctx context.Context, params json.RawMessage) (any, error) {
	p, err := decodeParams[hostkit.SecretSetParams](hostkit.MethodSecretSet, params)
	if err != nil {
		return nil, err
	}
	if err := checkSecretKey(p.Key); err != nil {
		return nil, err
	}
	switch {
	case p.Value == "":
		return nil, pluginsdk.NewError(pluginsdk.CodeInvalidParams, "an empty secret: delete it instead")
	case len(p.Value) > MaxSecretBytes:
		return nil, pluginsdk.NewError(pluginsdk.CodeInvalidParams, "a secret is at most %d bytes", MaxSecretBytes)
	case !utf8.ValidString(p.Value):
		return nil, pluginsdk.NewError(pluginsdk.CodeInvalidParams, "a secret is UTF-8 text")
	}
	release, err := a.ownSecrets(ctx)
	if err != nil {
		return nil, err
	}
	defer release()
	if err := a.m.writeSecretLocked(ctx, a.name, p.Key, p.Value); err != nil {
		return nil, pluginsdk.NewError(pluginsdk.CodeInternal, "%v", err)
	}
	a.hostLog("secret set: %s", p.Key)
	return struct{}{}, nil
}

func (a *actor) secretDelete(ctx context.Context, params json.RawMessage) (any, error) {
	p, err := decodeParams[hostkit.SecretKeyParams](hostkit.MethodSecretDelete, params)
	if err != nil {
		return nil, err
	}
	if err := checkSecretKey(p.Key); err != nil {
		return nil, err
	}
	release, err := a.ownSecrets(ctx)
	if err != nil {
		return nil, err
	}
	defer release()
	if _, err := a.m.deleteSecretLocked(ctx, a.name, p.Key); err != nil {
		return nil, pluginsdk.NewError(pluginsdk.CodeInternal, "%v", err)
	}
	a.hostLog("secret deleted: %s", p.Key)
	return struct{}{}, nil
}

func (a *actor) secretList(ctx context.Context, _ json.RawMessage) (any, error) {
	release, err := a.ownSecrets(ctx)
	if err != nil {
		return nil, err
	}
	defer release()
	list, err := listSecrets(ctx, a.m.opts.DB, a.name)
	if err != nil {
		return nil, pluginsdk.NewError(pluginsdk.CodeInternal, "%v", err)
	}
	if list == nil {
		list = []pluginsdk.SecretInfo{}
	}
	return list, nil
}
