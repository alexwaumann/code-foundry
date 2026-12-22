package hostkit

// The names of the protocol's methods. The types that they name are here or in pluginsdk, and
// internal/pluginproto of the app has all of it in one table.

// Host → plugin methods.
const (
	// MethodInitialize (request, 5 s): InitializeParams → InitializeResult.
	MethodInitialize = "initialize"
	// MethodInitialized (notification): the plugin is running; Plugin.Init runs now.
	MethodInitialized = "initialized"
	// MethodCommandInvoke (request, the command's timeout): CommandRequest → CommandResult.
	MethodCommandInvoke = "command/invoke"
	// MethodPing (request, every 30 s, 5 s): {} → {}. Two misses and the host restarts it.
	MethodPing = "ping"
	// MethodShutdown (request, 2 s): {} → {}. The plugin then exits; the host closes
	// stdin and signals the process group if it does not.
	MethodShutdown = "shutdown"
	// MethodSurfaceOpen (request, 5 s): SurfaceOpen → {}. The first viewer of an
	// instance opens it; the plugin then sends its view with view/update (within 10 s,
	// or the host shows "not responding"). A view/update sent before the answer counts.
	MethodSurfaceOpen = "surface/open"
	// MethodSurfaceVisibility (notification): SurfaceVisibility, when the instance's
	// viewers go from none to some (true, also right after open) and back (false). A
	// hidden instance may stop polling.
	MethodSurfaceVisibility = "surface/visibility"
	// MethodSurfaceClose (notification): SurfaceClose, after the instance had no viewer
	// for the host's grace (10 minutes), at once when its thread or project went away or
	// its when clause stopped holding (SurfaceClose.Reason says which).
	MethodSurfaceClose = "surface/close"
	// MethodSurfaceAct (request, 10 s): SurfaceAct → {}. An error's message is shown to
	// the user.
	MethodSurfaceAct = "surface/act"
	// MethodSurfaceRequest (request, 10 s): SurfaceRequest → the reply's JSON, at most
	// MaxPageReply bytes (SurfaceRequester).
	MethodSurfaceRequest = "surface/request"
	// MethodTerminalExited (notification): TerminalExited, when the process of one of the
	// plugin's terminals exits (Plugin.OnTerminalExit). The terminal stays, its screen
	// readable with terminal/read, until the plugin closes it.
	MethodTerminalExited = "terminal/exited"
	// MethodSecretChanged (notification): SecretChanged, when one of the plugin's secrets was
	// saved or deleted by the user (Plugin.OnSecretChanged): in the credential editor of one of
	// its pages, with `plugin secrets delete` or in Settings. Not sent for the plugin's own secret/set and
	// secret/delete.
	MethodSecretChanged = "secret/changed"
)

// Plugin → host methods.
const (
	// MethodHostInvoke (request): InvokeParams → InvokeResult. Any command but the
	// plugin management ones.
	MethodHostInvoke = "host/invoke"
	// MethodLog (notification): LogParams, into the plugin's log.
	MethodLog = "log"
	// MethodSecretGet, MethodSecretSet, MethodSecretDelete, MethodSecretList (requests)
	// reach the plugin's own Keychain namespace.
	MethodSecretGet    = "secret/get"
	MethodSecretSet    = "secret/set"
	MethodSecretDelete = "secret/delete"
	MethodSecretList   = "secret/list"
	// A method that the host does not know answers CodeMethodNotFound.
	//
	// MethodViewUpdate (request): ViewUpdateParams → ViewUpdateResult. The whole Page
	// of an open instance; the host validates it (an invalid page is refused with
	// CodeInvalidParams naming the problem, and the previous one stays), numbers it,
	// and coalesces bursts.
	MethodViewUpdate = "view/update"
	// MethodViewToast (notification): ToastParams, at most one a second.
	MethodViewToast = "view/toast"
	// MethodContextSet (notification): ContextParams, a predicate fact
	// <plugin>.<key> (global, or for one thread or project) the host's when clauses
	// read. A null value removes it. Facts last until the plugin process ends.
	MethodContextSet = "context/set"
	// MethodSetEnvironment (request): Environment → EnvironmentResult
	// (Host.SetEnvironment).
	MethodSetEnvironment = "session/setEnvironment"
	// Plugin threads: Claude threads the plugin owns, hidden from the user's thread list.
	//
	// MethodThreadCreate (request): ThreadCreateParams → ThreadCreateResult.
	MethodThreadCreate = "thread/create"
	// MethodThreadSend (request): ThreadSendParams → {}. Starts the thread's Claude when
	// it is stopped, like any message.
	MethodThreadSend = "thread/send"
	// MethodThreadArchive (request): ThreadRef → {}.
	MethodThreadArchive = "thread/archive"
	// MethodThreadList (request): {} → []PluginThread, the plugin's own threads, oldest
	// first.
	MethodThreadList = "thread/list"
	// Plugin terminals.
	//
	// MethodTerminalCreate (request): TerminalCreateParams → TerminalCreateResult.
	MethodTerminalCreate = "terminal/create"
	// MethodTerminalClose (request): TerminalRef → {}. Kills it (SIGHUP, then SIGKILL)
	// and forgets it.
	MethodTerminalClose = "terminal/close"
	// MethodTerminalList (request): {} → []PluginTerminal, the plugin's own terminals.
	MethodTerminalList = "terminal/list"
	// MethodTerminalRead (request): TerminalReadParams → TerminalReadResult, the plain
	// text on one of its terminals' screen, with Scrollback the history above it too.
	MethodTerminalRead = "terminal/read"
)

// Wake methods.
const (
	// MethodWakeSubscribed (host → plugin notification): WakeSubscription, a thread
	// subscribed to one of the plugin's wake sources. Sent when it subscribes and again,
	// for every live subscription, right after each initialized (so a restarted plugin
	// re-arms), those with Rearm set: treat a repeat as the same subscription.
	MethodWakeSubscribed = "wake/subscribed"
	// MethodWakeUnsubscribed (host → plugin notification): WakeUnsubscribed, the
	// subscription is gone (unsubscribed, a one-shot that fired, its thread archived or
	// removed). Stop watching for it.
	MethodWakeUnsubscribed = "wake/unsubscribed"
	// MethodWakeArmed (host → plugin notification): WakeArmed, sent once after each
	// initialized's replay of the live subscriptions (also when there were none). A
	// subscription the plugin remembers that was not replayed ended while it was down.
	MethodWakeArmed = "wake/armed"
	// MethodWakeFire (plugin → host request): WakeFire → WakeFireResult. Delivers a wake
	// to every subscription of the source whose args the match repeats.
	MethodWakeFire = "wake/fire"
)

// Notification methods.
const (
	// MethodNotificationPost (plugin → host request): Notification → NotifyResult.
	MethodNotificationPost = "notification/post"
	// MethodNotificationWithdraw (plugin → host request): NotificationWithdraw →
	// NotificationWithdrawResult.
	MethodNotificationWithdraw = "notification/withdraw"
)

// The app's data for a plugin's backend (Read, Watch): the same resources, arguments and
// values as a page's, by the declarations in pageapi.
const (
	// MethodDataRead (plugin → host) reads a resource once (DataParams); the answer is a
	// DataValue. A failure is a JSON-RPC error whose data is a DataErrorData.
	MethodDataRead = "data/read"
	// MethodDataWatch (plugin → host) starts a watch of a resource (DataParams) and answers
	// with its id (DataWatchRef). It is the plugin's until data/unwatch, or until its process
	// ends.
	MethodDataWatch = "data/watch"
	// MethodDataNext (plugin → host, DataWatchRef) waits until the watch has a value that it
	// has not answered with yet, and answers with the newest (DataValue): values in between
	// are skipped. An error is an answer too, with the last value if that still stands, and the
	// watch goes on after it. The plugin asks
	// again when it has taken the answer, so a slow one never has values waiting for it.
	MethodDataNext = "data/next"
	// MethodDataUnwatch (plugin → host, DataWatchRef) ends a watch, and its data/next. Once it
	// is answered, the watch no longer counts as one of the plugin's.
	MethodDataUnwatch = "data/unwatch"
)
