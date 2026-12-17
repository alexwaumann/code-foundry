package pluginsdk

import (
	"bytes"
	"encoding/json"
	"reflect"
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Method is one method of the protocol: who sends it, and the types of what it takes and
// gives. Methods lists them all, for a plugin written without the SDK and for the checks
// that hold their names to the rules of the app's public contract.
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

// Methods is every method of protocol ProtocolVersion, in the order the reference lists them.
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
		return NewError(CodeMethodNotFound, "unknown method %q", method)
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
			return NewError(CodeInvalidParams, "%s has no field %s in protocol %d", method, field, ProtocolVersion)
		}
		return NewError(CodeInvalidParams, "%s: %s", method, strings.TrimPrefix(err.Error(), "json: "))
	}
	if dec.More() {
		return NewError(CodeInvalidParams, "%s: more than one value", method)
	}
	return nil
}

var methods = []Method{
	// Host → plugin.
	{Name: MethodInitialize, FromHost: true, Params: of[InitializeParams](), Result: of[InitializeResult]()},
	{Name: MethodInitialized, FromHost: true, Notification: true},
	{Name: MethodPing, FromHost: true},
	{Name: MethodShutdown, FromHost: true},
	{Name: MethodCommandInvoke, FromHost: true, Params: of[CommandRequest](), Result: of[CommandResult]()},
	{Name: MethodSurfaceOpen, FromHost: true, Params: of[SurfaceOpen]()},
	{Name: MethodSurfaceVisibility, FromHost: true, Notification: true, Params: of[SurfaceVisibility]()},
	{Name: MethodSurfaceClose, FromHost: true, Notification: true, Params: of[SurfaceClose]()},
	{Name: MethodSurfaceAct, FromHost: true, Params: of[SurfaceAct]()},
	// The answer is the JSON that the page declares for the request.
	{Name: MethodPageRequest, FromHost: true, Params: of[PageRequest]()},
	{Name: MethodTerminalExited, FromHost: true, Notification: true, Params: of[TerminalExited]()},
	{Name: MethodSecretChanged, FromHost: true, Notification: true, Params: of[SecretChanged]()},
	{Name: MethodWakeSubscribed, FromHost: true, Notification: true, Params: of[WakeSubscription]()},
	{Name: MethodWakeArmed, FromHost: true, Notification: true, Params: of[WakeArmed]()},
	{Name: MethodWakeUnsubscribed, FromHost: true, Notification: true, Params: of[WakeUnsubscribed]()},

	// Plugin → host.
	{Name: MethodLog, Notification: true, Params: of[LogParams]()},
	{Name: MethodHostInvoke, Params: of[InvokeParams](), Result: of[CommandResult]()},
	{Name: MethodSecretGet, Params: of[SecretKeyParams](), Result: of[SecretGetResult]()},
	{Name: MethodSecretSet, Params: of[SecretSetParams]()},
	{Name: MethodSecretDelete, Params: of[SecretKeyParams]()},
	{Name: MethodSecretList, Result: of[[]SecretInfo]()},
	{Name: MethodSecretRequestAccess, Params: of[SecretAccessParams](), Result: of[SecretAccessResult]()},
	{Name: MethodSecretGetShared, Params: of[SharedSecretParams](), Result: of[SecretGetResult]()},
	{Name: MethodSecretReplaceShared, Params: of[SharedSecretParams]()},
	{Name: MethodSurfaceCompanion, Params: of[CompanionParams](), Result: of[pageapi.CompanionState]()},
	{Name: MethodViewUpdate, Params: of[ViewUpdateParams](), Result: of[ViewUpdateResult]()},
	{Name: MethodViewToast, Notification: true, Params: of[ToastParams]()},
	{Name: MethodContextSet, Notification: true, Params: of[ContextParams]()},
	{Name: MethodDataRead, Params: of[DataParams](), Result: of[DataValue]()},
	{Name: MethodDataWatch, Params: of[DataParams](), Result: of[DataWatchRef]()},
	{Name: MethodDataNext, Params: of[DataWatchRef](), Result: of[DataValue]()},
	{Name: MethodDataUnwatch, Params: of[DataWatchRef]()},
	{Name: MethodSetEnvironment, Params: of[Environment](), Result: of[EnvironmentResult]()},
	{Name: MethodThreadCreate, Params: of[ThreadCreateParams](), Result: of[ThreadCreateResult]()},
	{Name: MethodThreadSend, Params: of[ThreadSendParams]()},
	{Name: MethodThreadArchive, Params: of[ThreadRef]()},
	{Name: MethodThreadList, Result: of[[]PluginThread]()},
	{Name: MethodTerminalCreate, Params: of[TerminalCreateParams](), Result: of[TerminalCreateResult]()},
	{Name: MethodTerminalClose, Params: of[TerminalRef]()},
	{Name: MethodTerminalList, Result: of[[]PluginTerminal]()},
	{Name: MethodTerminalRead, Params: of[TerminalReadParams](), Result: of[TerminalReadResult]()},
	{Name: MethodWakeFire, Params: of[WakeFire](), Result: of[WakeFireResult]()},
	{Name: MethodNotificationPost, Params: of[Notification](), Result: of[NotifyResult]()},
	{Name: MethodNotificationWithdraw, Params: of[NotificationWithdraw](), Result: of[NotificationWithdrawResult]()},
}
