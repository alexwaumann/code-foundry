package pluginsdk

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// Wake sources (docs/notes/plugins-wake-sources.md). A plugin declares the events an
// agent may wait for in its manifest (Manifest.Wakes); an agent subscribes its thread
// with `code-foundry thread subscribe --plugin <plugin>/<source> [--arg k=v …]`; the host
// tells the plugin (wake/subscribed, again for every live subscription after each
// start with rearm set, then wake/armed, so a restarted plugin re-arms and drops what
// ended while it was down) and the plugin fires the source
// (Host.FireWake) when the event happens. The host delivers a wake message into every
// subscribed thread whose args the fire's match covers. A wake goes
// only to threads that asked for it.

// Wake arg contexts: an arg with one defaults to the subscribing thread's id, its pull
// request ("owner/name#123": its branch's, else the first it linked) or its project's
// id when the subscriber does not give it.
const (
	// WakeContextThread is the subscribing thread's id.
	WakeContextThread pageapi.PluginWakeContext = "thread"
	// WakeContextPR is the thread's pull request, as owner/name#123.
	WakeContextPR pageapi.PluginWakeContext = "pr"
	// WakeContextProject is the id of the thread's project.
	WakeContextProject pageapi.PluginWakeContext = "project"
)

// Wake arg types. A duration is a Go duration ("10s", "1m30s"), more than zero.
const (
	// WakeArgString is any text of one line. An arg without a type is one.
	WakeArgString pageapi.PluginWakeArgType = "string"
	// WakeArgInt is a whole number.
	WakeArgInt pageapi.PluginWakeArgType = "int"
	// WakeArgBool is true or false.
	WakeArgBool pageapi.PluginWakeArgType = "bool"
	// WakeArgEnum is one of the values in WakeArgSpec.Enum.
	WakeArgEnum pageapi.PluginWakeArgType = "enum"
	// WakeArgDuration is a Go duration over zero ("10s", "1m30s").
	WakeArgDuration pageapi.PluginWakeArgType = "duration"
)

// Wake limits.
const (
	// MaxWakePayload is how many bytes of JSON a fire's payload may have (WakeFire.Payload).
	MaxWakePayload = 8 << 10
	// MaxWakeTitle is how many characters a fire's title may have (WakeFire.Title).
	MaxWakeTitle = 200

	maxWakes    = 50
	maxWakeArgs = 16
)

// WakeSpec declares one wake source.
type WakeSpec struct {
	// Name is a name as the plugin's (Manifest.Name): the subscription's target is "<plugin>/<name>".
	Name string `json:"name"`
	// Title is what the lists of wake sources call it, in at most MaxTitle characters.
	Title string `json:"title"`
	// Description says when it fires and what the payload carries.
	Description string `json:"description,omitempty"`
	// Args are what a subscription may narrow it down with.
	Args []WakeArgSpec `json:"args,omitempty"`
}

// WakeArgSpec declares one argument of a wake source. A subscription keeps its args (as
// strings); a fire matches the subscriptions whose args it all repeats.
type WakeArgSpec struct {
	// Name is kebab-case.
	Name string `json:"name"`
	// Type is WakeArgString when left out.
	Type pageapi.PluginWakeArgType `json:"type,omitempty"`
	// Description says what it is for, in at most 300 characters.
	Description string `json:"description,omitempty"`
	// Required: nobody can subscribe without a value for it. A required arg has no Default.
	Required bool `json:"required,omitempty"`
	// Enum are the values that a WakeArgEnum has, and only that.
	Enum []string `json:"enum,omitempty"`
	// Default is kept when the subscriber gives no value (and the context has none).
	Default string `json:"default,omitempty"`
	// Context is set for string args only: the value defaults to the subscribing thread's.
	Context pageapi.PluginWakeContext `json:"context,omitempty"`
}

// validateWakes checks Manifest.Wakes; bad reports each problem.
func validateWakes(wakes []WakeSpec, bad func(field, format string, a ...any)) {
	if len(wakes) > maxWakes {
		bad("wakes", "more than %d", maxWakes)
	}
	names := map[string]bool{}
	for i, w := range wakes {
		f := fmt.Sprintf("wakes[%d]", i)
		switch {
		case !hostkit.ValidName(w.Name):
			bad(f+".name", "%q %s", w.Name, hostkit.NameRule)
		case names[w.Name]:
			bad(f+".name", "%q declared twice", w.Name)
		}
		names[w.Name] = true
		if w.Title == "" || utf8.RuneCountInString(w.Title) > MaxTitle {
			bad(f+".title", "required, at most %d characters", MaxTitle)
		}
		if utf8.RuneCountInString(w.Description) > maxDescription {
			bad(f+".description", "longer than %d characters", maxDescription)
		}
		if len(w.Args) > maxWakeArgs {
			bad(f+".args", "more than %d", maxWakeArgs)
		}
		args := map[string]bool{}
		for j, a := range w.Args {
			af := fmt.Sprintf("%s.args[%d]", f, j)
			if err := a.validate(); err != nil {
				bad(af, "%v", err)
			}
			if args[a.Name] {
				bad(af+".name", "%q declared twice", a.Name)
			}
			args[a.Name] = true
		}
	}
}

func (a WakeArgSpec) validate() error {
	t := a.typeOr()
	switch {
	case !hostkit.ValidName(a.Name):
		return fmt.Errorf("name %q %s", a.Name, hostkit.NameRule)
	case !known(t):
		return fmt.Errorf("unknown type %q (string, int, bool, enum or duration)", a.Type)
	case t == WakeArgEnum && len(a.Enum) == 0:
		return errors.New("an enum arg needs values")
	case t != WakeArgEnum && len(a.Enum) > 0:
		return errors.New("enum values on a non-enum arg")
	case a.Required && a.Default != "":
		return errors.New("a required arg cannot have a default")
	case a.Context != "" && !known(a.Context):
		return fmt.Errorf("unknown context %q (thread, pr or project)", a.Context)
	case a.Context != "" && t != WakeArgString:
		return errors.New("a context arg must be a string")
	case utf8.RuneCountInString(a.Description) > maxDescription:
		return fmt.Errorf("description longer than %d characters", maxDescription)
	case a.Default != "":
		if err := hostkit.CheckWakeArg(t, a.Enum, a.Default); err != nil {
			return fmt.Errorf("default: %w", err)
		}
	}
	return nil
}

// typeOr returns the arg's type, WakeArgString when unset.
func (a WakeArgSpec) typeOr() pageapi.PluginWakeArgType {
	if a.Type == "" {
		return WakeArgString
	}
	return a.Type
}

// WakeSubscription is wake/subscribed's params.
type WakeSubscription struct {
	// ID is the host's id of the subscription ("sub-…").
	ID string `json:"id"`
	// Source is the wake source's name.
	Source string `json:"source"`
	// Args are the subscription's args: given, defaulted, or taken from the
	// subscriber's context. An optional arg without a value is absent.
	Args map[string]string `json:"args,omitempty"`
	// Context is the subscribing thread's: its id, project and worktree.
	Context UiContext `json:"context"`
	// Repeat: the subscription stays after a fire; otherwise the host removes it (and
	// sends wake/unsubscribed) after the first fire that reaches it.
	Repeat bool `json:"repeat,omitempty"`
	// Rearm: the host is replaying a live subscription after the plugin started (it may
	// be one the plugin remembers from before); false for a thread subscribing now.
	Rearm bool `json:"rearm,omitempty"`
}

// WakeArmed is wake/armed's params: how many live subscriptions the host replayed.
type WakeArmed struct {
	// Count is how many subscriptions came with Rearm.
	Count int `json:"count"`
}

// WakeUnsubscribed is wake/unsubscribed's params: the subscription that went.
type WakeUnsubscribed struct {
	// ID is the subscription's (WakeSubscription.ID).
	ID string `json:"id"`
	// Source is the wake source's name.
	Source string `json:"source,omitempty"`
}

// WakeFire is wake/fire's params.
type WakeFire struct {
	// Source is the wake source's name in the manifest (WakeSpec.Name).
	Source string `json:"source"`
	// Match selects the subscriptions: one is woken when each of its args equals the
	// match's value of that name (a subscription with fewer args matches more fires).
	// Names must be the source's args.
	Match map[string]string `json:"match,omitempty"`
	// Title is one line (at most MaxWakeTitle characters): the wake's header reads
	// "<plugin>: <source> — <title>".
	Title string `json:"title"`
	// Payload is any JSON (at most MaxWakePayload bytes), handed to the agent as is.
	Payload any `json:"payload,omitempty"`
	// Notification, when set, is the event's notification: raised only when no subscribed
	// thread got the wake, unless it is time-sensitive. Report an event this way, once: a
	// separate Notify for an event that also wakes a thread puts it in front of the user twice.
	Notification *Notification `json:"notification,omitempty"`
}

// WakeFireResult is wake/fire's answer: how many threads were woken (a thread over its
// wake limit is not), and what became of an attached notification.
type WakeFireResult struct {
	// Delivered is how many threads got the wake.
	Delivered int `json:"delivered"`
	// Notification is what the attached notification did (Outcome NotifyRouted when a
	// thread got the wake and it was not raised); nil without one.
	Notification *NotifyResult `json:"notification,omitempty"`
}

// FireWake fires one of the plugin's wake sources: every thread subscribed to it whose
// subscription's args all equal Match's gets a wake message with Title and Payload. The
// result says how many threads were woken, and what became of an attached Notification
// (NotifyRouted when a thread took it).
func (h *Host) FireWake(ctx context.Context, p WakeFire) (WakeFireResult, error) {
	raw, err := json.Marshal(p.Payload)
	if err != nil {
		return WakeFireResult{}, fmt.Errorf("pluginsdk: encode wake payload: %w", err)
	}
	if len(raw) > MaxWakePayload {
		return WakeFireResult{}, fmt.Errorf("pluginsdk: wake payload of %d bytes (at most %d)", len(raw), MaxWakePayload)
	}
	p.Payload = json.RawMessage(raw)
	var res WakeFireResult
	err = h.conn.Call(ctx, hostkit.MethodWakeFire, p, &res)
	return res, err
}

// WakeHint is the plugin's WakeHint for its own name.
func (h *Host) WakeHint(source string, args map[string]string) string {
	return WakeHint(h.Name(), source, args)
}

// WakeHint returns the command line that subscribes the thread it runs in to a wake
// source: "code-foundry thread subscribe --plugin gh-actions/checks-done --arg
// pr=owner/name#12". End every message, notice or timeline text about an event with
// it, so an agent that reads it waits for the next one instead of polling; never a flag
// reason (one line of at most 80 characters: the line does not fit). Args are sorted by
// name; a value the shell would split or expand is single-quoted.
func WakeHint(plugin, source string, args map[string]string) string {
	var b strings.Builder
	b.WriteString("code-foundry thread subscribe --plugin ")
	b.WriteString(shellWord(plugin + "/" + source))
	keys := make([]string, 0, len(args))
	for k := range args {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		b.WriteString(" --arg ")
		b.WriteString(shellWord(k + "=" + args[k]))
	}
	return b.String()
}

var plainWord = regexp.MustCompile(`^[A-Za-z0-9._/#:=@%+,-]+$`)

// shellWord quotes s for a POSIX shell when it needs it.
func shellWord(s string) string {
	if plainWord.MatchString(s) {
		return s
	}
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}
