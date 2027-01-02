package command

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/store/request"
)

// Internal is what a command or an argument is for when it is the app's own part of
// something, and no use to a person, a script or an agent. What is marked is not listed to
// anybody else, so help, the guide, the skills, completion, command.list (but with --all) and
// cmd/contractlint have none of it, and Invoke refuses it. Who a caller is comes from its
// credential, never from what it says (Context.Window).
type Internal int

const (
	// Public is everybody's.
	Public Internal = iota
	// ForWindow: only the app's window runs the command or sets the argument.
	ForWindow
	// ForQuestion: an argument that carries what a question was about back to the command
	// (ConfirmError.Bind). Invoke takes only a value that it handed out with a question itself.
	ForQuestion
	// ForSearch: a command that only agent search's own run has (Context.Search).
	ForSearch
	// ForUser: what decides trust or holds secrets, the user's alone: the window's own controls
	// and a terminal of theirs (Context.ByUser). Nobody can ask for it.
	ForUser
	// ForEmber: how Ember keeps its tasks, requests and memory. Ember's own thread runs it, and
	// what ForUser lets in; everybody else sends Ember a message.
	ForEmber
	// ForUndo: a way back that only undo.run runs (Undo.Back), with what the change recorded
	// (UndoingIn). Nobody calls it with arguments of their own: those could make anything again
	// at any value, such as a branch at any commit.
	ForUndo
)

// SetEmberThread is how the registry knows Ember's thread, whose agent runs what is ForEmber:
// thread gives its id now, "" while it has none.
func (r *Registry) SetEmberThread(thread func() string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.emberThread = thread
}

// mayRun reports whether uctx may run a command that is marked i. Who asks is its credential
// (Context.Agent, Thread, Window), never what it says. The caller does not hold r.mu.
func (r *Registry) mayRun(i Internal, uctx Context) bool {
	return r.mayRunWith(i, uctx, r.ember())
}

// mayRunWith is mayRun with ember, Ember's thread, looked up already.
func (r *Registry) mayRunWith(i Internal, uctx Context, ember string) bool {
	switch i {
	case Public:
		return true
	case ForSearch:
		return uctx.Search != ""
	case ForUser:
		return uctx.byUser()
	case ForEmber:
		return uctx.byUser() || uctx.Agent && uctx.Thread != "" && uctx.Thread == ember
	case ForUndo:
		return false // undo.run's way back alone (Invoke), whoever runs undo.run
	default:
		return uctx.FromWindow()
	}
}

// ember is Ember's thread, "" for none.
func (r *Registry) ember() string {
	r.mu.RLock()
	f := r.emberThread
	r.mu.RUnlock()
	if f == nil {
		return ""
	}
	return f()
}

// byUser is ByUser for a call as it came in, before Invoke has set CallerThreadID.
func (c Context) byUser() bool {
	c.CallerThreadID = c.callerThread()
	return c.ByUser()
}

// refusal is why name does not run for who asks; "" for a public command.
func (i Internal) refusal(name string) string {
	switch i {
	case Public:
		return ""
	case ForSearch:
		return name + " is agent search's own: only the search it belongs to runs it"
	case ForUser:
		return name + " is the user's alone: only they run it, in the app or in a terminal of theirs"
	case ForEmber:
		return name + " is Ember's own: only Ember and the user run it; send Ember a message instead"
	case ForUndo:
		return name + " is an undo's way back: only undo run runs it, with what the change recorded"
	default:
		return name + " is the app's own: only its window runs it"
	}
}

// validateInternal checks the marks of c and its arguments.
func (c *Command) validateInternal() error {
	if c.Internal < Public || c.Internal > ForUndo || c.Internal == ForQuestion {
		return fmt.Errorf("a command cannot be internal %d", c.Internal)
	}
	for _, a := range c.Args {
		switch {
		case a.Internal < Public || a.Internal > ForQuestion:
			return fmt.Errorf("arg %q: an argument cannot be internal %d", a.Name, a.Internal)
		case a.Internal != Public && a.Positional:
			return fmt.Errorf("arg %q: an internal arg has no place on the command line", a.Name)
		case a.Internal != Public && a.Required && c.Internal == Public:
			return fmt.Errorf("arg %q: nobody but the app could run a command that requires an internal arg", a.Name)
		case a.Internal == ForQuestion && (a.Type != String || a.Default != ""):
			return fmt.Errorf("arg %q: what a question is about is a string without a default", a.Name)
		}
	}
	return nil
}

// visible is c as uctx may see it: without the arguments that are not its to give.
func (c Command) visible(uctx Context) Command {
	hidden := func(a ArgSpec) bool {
		return a.Internal == ForQuestion || a.Internal == ForWindow && !uctx.FromWindow()
	}
	if slices.ContainsFunc(c.Args, hidden) {
		c.Args = slices.DeleteFunc(slices.Clone(c.Args), hidden)
	}
	return c
}

// ownArgs is raw as the command reads it: what a question carried is opened. It refuses an
// internal argument from who may not give it.
func (r *Registry) ownArgs(c Command, uctx Context, raw map[string]string) (map[string]string, error) {
	out, cloned := raw, false
	for _, a := range c.Args {
		v, ok := raw[a.Name]
		if !ok || a.Internal == Public {
			continue
		}
		if a.Internal == ForWindow {
			if !uctx.FromWindow() {
				return nil, InvalidArg(a.Name, "argument %q is the app's own: only its window sets it", a.Name)
			}
			continue
		}
		open, ok := r.unseal(c.Name, a.Name, v)
		if !ok {
			return nil, InvalidArg(a.Name, "argument %q is the app's own: it comes with the answer to the command's question", a.Name)
		}
		if !cloned {
			out, cloned = maps.Clone(raw), true
		}
		out[a.Name] = open
	}
	return out, nil
}

// sealQuestion is ce with the values that its answer carries back sealed: the clients hand
// Bind on as it is, and only what this registry handed out opens again (ownArgs).
func (r *Registry) sealQuestion(c Command, ce *ConfirmError) *ConfirmError {
	out := *ce
	out.Bind = maps.Clone(ce.Bind)
	for _, a := range c.Args {
		if v, ok := out.Bind[a.Name]; ok && a.Internal == ForQuestion {
			out.Bind[a.Name] = r.seal(c.Name, a.Name, v)
		}
	}
	return &out
}

// sealCall seals what a thread's request carries back to c the same way, as the queue carries
// it out (CarryOut): only the call that the user allowed opens its values again.
func (r *Registry) sealCall(c Command, call *request.Call) {
	if call == nil || call.Command != c.Name {
		return
	}
	for _, a := range c.Args {
		if v, ok := call.Args[a.Name]; ok && a.Internal == ForQuestion {
			call.Args = maps.Clone(call.Args)
			call.Args[a.Name] = r.seal(c.Name, a.Name, v)
		}
	}
}

// newSealKey is what a registry signs its questions with. It is new with every daemon: a
// question that was open over a restart is asked again.
func newSealKey() []byte {
	key := make([]byte, sha256.Size)
	_, _ = rand.Read(key) // never fails (crypto/rand)
	return key
}

func (r *Registry) seal(command, arg, value string) string {
	mac := hmac.New(sha256.New, r.sealKey)
	fmt.Fprintf(mac, "%q %q %q", command, arg, value)
	return value + "." + hex.EncodeToString(mac.Sum(nil))
}

func (r *Registry) unseal(command, arg, sealed string) (value string, ok bool) {
	i := strings.LastIndexByte(sealed, '.')
	if i < 0 {
		return "", false
	}
	value = sealed[:i]
	return value, hmac.Equal([]byte(sealed), []byte(r.seal(command, arg, value)))
}
