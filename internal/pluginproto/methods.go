// Package pluginproto is the plugin protocol in one table: every method, who sends it and the
// types of what it takes and gives. The daemon checks with it what a plugin sends, and
// cmd/contractlint holds its names to the rules of the public contract. A plugin has no use for
// it: with the SDK it calls the methods of pluginsdk.Host, and without it its author reads the
// protocol's reference (reference/protocol.md of the plugin skill).
package pluginproto

import (
	"bytes"
	"encoding/json"
	"reflect"
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// Method is one method of the protocol: who sends it, and the types of what it takes and
// gives.
type Method struct {
	Name string
	// FromHost: the host sends it to the plugin. Otherwise the plugin sends it to the host.
	FromHost bool
	// Notification: it has no answer, and Result is nil.
	Notification bool
	// Params is the type of its params, nil for {}. Result is the type of its answer, nil
	// for {}.
	Params, Result reflect.Type
}

// Methods is every method of protocol pluginsdk.ProtocolVersion, in the order the reference lists them.
func Methods() []Method {
	return slices.Clone(methods)
}

func of[T any]() reflect.Type { return reflect.TypeFor[T]() }

// byName is methods by their names.
var byName = func() map[string]Method {
	out := make(map[string]Method, len(methods))
	for _, m := range methods {
		out[m.Name] = m
	}
	return out
}()

// CheckParams says whether params, sent with method, are what Methods declares for it: every
// member of the object, and of the objects in it, names a field of its type. A member that no
// field names, such as one of another protocol, is an error with CodeInvalidParams, and so is a
// value of another type. Params left out, or null, are {}. A method that Methods does not have
// is an error with CodeMethodNotFound.
//
// The host checks what a plugin sends with it before anything else, so a plugin that writes a
// name wrongly is told so, and is never taken to mean something else.
func CheckParams(method string, params json.RawMessage) error {
	m, ok := byName[method]
	if !ok {
		return hostkit.NewError(hostkit.CodeMethodNotFound, "unknown method %q", method)
	}
	if p := bytes.TrimSpace(params); len(p) == 0 || string(p) == "null" {
		return nil
	}
	t := m.Params
	if t == nil {
		t = reflect.TypeFor[struct{}]()
	}
	dec := json.NewDecoder(bytes.NewReader(params))
	dec.DisallowUnknownFields()
	if err := dec.Decode(reflect.New(t).Interface()); err != nil {
		if field, ok := strings.CutPrefix(err.Error(), "json: unknown field "); ok {
			return hostkit.NewError(hostkit.CodeInvalidParams, "%s has no field %s in protocol %d", method, field, pluginsdk.ProtocolVersion)
		}
		return hostkit.NewError(hostkit.CodeInvalidParams, "%s: %s", method, strings.TrimPrefix(err.Error(), "json: "))
	}
	if dec.More() {
		return hostkit.NewError(hostkit.CodeInvalidParams, "%s: more than one value", method)
	}
	return nil
}

var methods = []Method{
	// Host → plugin.
	{Name: hostkit.MethodInitialize, FromHost: true, Params: of[hostkit.InitializeParams](), Result: of[hostkit.InitializeResult]()},
	{Name: hostkit.MethodInitialized, FromHost: true, Notification: true},
	{Name: hostkit.MethodPing, FromHost: true},
	{Name: hostkit.MethodShutdown, FromHost: true},
	{Name: hostkit.MethodCommandInvoke, FromHost: true, Params: of[pluginsdk.CommandRequest](), Result: of[pluginsdk.CommandResult]()},
	{Name: hostkit.MethodSurfaceOpen, FromHost: true, Params: of[pluginsdk.SurfaceOpen]()},
	{Name: hostkit.MethodSurfaceVisibility, FromHost: true, Notification: true, Params: of[hostkit.SurfaceVisibility]()},
	{Name: hostkit.MethodSurfaceClose, FromHost: true, Notification: true, Params: of[pluginsdk.SurfaceClose]()},
	{Name: hostkit.MethodSurfaceAct, FromHost: true, Params: of[pluginsdk.SurfaceAct]()},
	// The answer is the JSON that the page declares for the request.
	{Name: hostkit.MethodSurfaceRequest, FromHost: true, Params: of[pluginsdk.SurfaceRequest]()},
	{Name: hostkit.MethodTerminalExited, FromHost: true, Notification: true, Params: of[pluginsdk.TerminalExited]()},
	{Name: hostkit.MethodSecretChanged, FromHost: true, Notification: true, Params: of[pluginsdk.SecretChanged]()},
	{Name: hostkit.MethodWakeSubscribed, FromHost: true, Notification: true, Params: of[pluginsdk.WakeSubscription]()},
	{Name: hostkit.MethodWakeArmed, FromHost: true, Notification: true, Params: of[pluginsdk.WakeArmed]()},
	{Name: hostkit.MethodWakeUnsubscribed, FromHost: true, Notification: true, Params: of[pluginsdk.WakeUnsubscribed]()},

	// Plugin → host.
	{Name: hostkit.MethodLog, Notification: true, Params: of[pluginsdk.LogParams]()},
	{Name: hostkit.MethodHostInvoke, Params: of[pluginsdk.InvokeParams](), Result: of[pluginsdk.InvokeResult]()},
	{Name: hostkit.MethodSecretGet, Params: of[hostkit.SecretKeyParams](), Result: of[hostkit.SecretGetResult]()},
	{Name: hostkit.MethodSecretSet, Params: of[hostkit.SecretSetParams]()},
	{Name: hostkit.MethodSecretDelete, Params: of[hostkit.SecretKeyParams]()},
	{Name: hostkit.MethodSecretList, Result: of[[]pluginsdk.SecretInfo]()},
	{Name: hostkit.MethodViewUpdate, Params: of[hostkit.ViewUpdateParams](), Result: of[hostkit.ViewUpdateResult]()},
	{Name: hostkit.MethodViewToast, Notification: true, Params: of[pluginsdk.ToastParams]()},
	{Name: hostkit.MethodContextSet, Notification: true, Params: of[pluginsdk.ContextParams]()},
	{Name: hostkit.MethodDataRead, Params: of[pluginsdk.DataParams](), Result: of[hostkit.DataValue]()},
	{Name: hostkit.MethodDataWatch, Params: of[pluginsdk.DataParams](), Result: of[hostkit.DataWatchRef]()},
	{Name: hostkit.MethodDataNext, Params: of[hostkit.DataWatchRef](), Result: of[hostkit.DataValue]()},
	{Name: hostkit.MethodDataUnwatch, Params: of[hostkit.DataWatchRef]()},
	{Name: hostkit.MethodSetEnvironment, Params: of[pluginsdk.Environment](), Result: of[pluginsdk.EnvironmentResult]()},
	{Name: hostkit.MethodThreadCreate, Params: of[pluginsdk.ThreadCreateParams](), Result: of[pluginsdk.ThreadCreateResult]()},
	{Name: hostkit.MethodThreadSend, Params: of[pluginsdk.ThreadSendParams]()},
	{Name: hostkit.MethodThreadArchive, Params: of[pluginsdk.ThreadRef]()},
	{Name: hostkit.MethodThreadList, Result: of[[]pluginsdk.PluginThread]()},
	{Name: hostkit.MethodTerminalCreate, Params: of[pluginsdk.TerminalCreateParams](), Result: of[pluginsdk.TerminalCreateResult]()},
	{Name: hostkit.MethodTerminalClose, Params: of[pluginsdk.TerminalRef]()},
	{Name: hostkit.MethodTerminalList, Result: of[[]pluginsdk.PluginTerminal]()},
	{Name: hostkit.MethodTerminalRead, Params: of[pluginsdk.TerminalReadParams](), Result: of[pluginsdk.TerminalReadResult]()},
	{Name: hostkit.MethodWakeFire, Params: of[pluginsdk.WakeFire](), Result: of[pluginsdk.WakeFireResult]()},
	{Name: hostkit.MethodNotificationPost, Params: of[pluginsdk.Notification](), Result: of[pluginsdk.NotifyResult]()},
	{Name: hostkit.MethodNotificationWithdraw, Params: of[pluginsdk.NotificationWithdraw](), Result: of[pluginsdk.NotificationWithdrawResult]()},
}
