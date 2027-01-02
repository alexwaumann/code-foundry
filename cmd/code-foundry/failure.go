package main

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The CLI's exit codes (docs/CONTRACT.md). A script branches on these; with --json it
// has the code of the failure as well.
const (
	exitDone    = 0
	exitFailed  = 1
	exitUsage   = 2 // the call itself is wrong: the same one fails again
	exitConfirm = 3 // the command asks first: nothing was done
	exitTimeout = 124
	// exitOwn is every failure of the CLI itself in a verb that passes on what a program ended
	// with (programExits), whose own 1, 2, 3 or 124 would read the same.
	exitOwn = 125
)

// programExits are the verbs that end with the exit code of a program they waited for, and the
// yes/no flag without which they do not ("" is always).
var programExits = map[string]string{
	"action.run":    "wait",
	"action.output": "watch",
}

// failure is a call that did not do what it was asked. finish says it: on stderr, once, and
// with --json on stdout too.
type failure struct {
	code pageapi.ErrorCode
	msg  string
	// data is the result of a command that has one all the same: which threads of several were
	// archived, what a page's check found, what an action printed.
	data json.RawMessage
	// exit is set where the code does not decide it, 0 where it does (exitCode).
	exit int
	// program: exit is what a program ended with, passed on as it is.
	program bool
	// said: stderr has it already.
	said bool
	// cause is the error it is made of, where a caller looks for one.
	cause error
}

func (f *failure) Error() string { return f.msg }
func (f *failure) Unwrap() error { return f.cause }

// failedWith prints a failure of the command called name and returns it.
func (cl *cli) failedWith(name string, code pageapi.ErrorCode, msg string) *failure {
	fmt.Fprintf(cl.stderr, "code-foundry %s: %s\n", name, msg)
	return &failure{code: code, msg: msg, said: true}
}

// failedAt is failedWith before there is a command.
func (cl *cli) failedAt(code pageapi.ErrorCode, msg string) *failure {
	fmt.Fprintf(cl.stderr, "code-foundry: %s\n", msg)
	return &failure{code: code, msg: msg, said: true}
}

// saidUsage is a mistake in the call that stderr has already.
func saidUsage(msg string) *failure { return &failure{code: pageapi.Invalid, msg: msg, said: true} }

// unreachable is a daemon that could not be started or does not answer. One that answered and
// refused who calls (client.Connect) is that answer, which trying again does not change.
func unreachable(err error) error {
	if connect.CodeOf(err) == connect.CodePermissionDenied {
		return failureOf(err)
	}
	return &failure{code: pageapi.Unavailable, msg: err.Error(), cause: err}
}

// failureOf is err as a failure: what is none yet is something that went wrong on the way to
// the command or back.
func failureOf(err error) *failure {
	if f := (*failure)(nil); errors.As(err, &f) {
		return f
	}
	code := pageapi.Failed
	switch ce := (*connect.Error)(nil); {
	case errors.Is(err, errConnLost):
		code = pageapi.Unavailable
	case errors.Is(err, context.Canceled):
		code = pageapi.Cancelled
	case errors.Is(err, context.DeadlineExceeded):
		code = pageapi.Timeout
	case errors.As(err, &ce):
		code = errorCode(ce)
	}
	return &failure{code: code, msg: err.Error()}
}

// finish ends a call: it says a failure that nothing has said yet, prints it as --json has it,
// and returns the exit code. With --json, stdout holds what the command declares if and only if
// that is 0.
func (cl *cli) finish(err error) int {
	if err == nil {
		return exitDone
	}
	f := failureOf(err)
	if !f.said {
		fmt.Fprintln(cl.stderr, "code-foundry:", f.msg)
	}
	if cl.asJSON {
		fmt.Fprintln(cl.stdout, f.json())
	}
	return cl.exitCode(f)
}

// json is the failure as --json has it.
func (f *failure) json() string {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(struct {
		Error string            `json:"error"`
		Code  pageapi.ErrorCode `json:"code"`
		Data  json.RawMessage   `json:"data,omitempty"`
	}{f.msg, f.code, f.data}); err != nil {
		// data that is no JSON, which the daemon does not send.
		return (&failure{code: f.code, msg: f.msg}).json()
	}
	return strings.TrimSuffix(b.String(), "\n")
}

func (cl *cli) exitCode(f *failure) int {
	switch {
	case f.program:
		return f.exit
	case cl.passesExit:
		return exitOwn
	case f.exit != 0:
		return f.exit
	}
	switch f.code {
	case pageapi.Invalid:
		return exitUsage
	case pageapi.ConfirmationRequired:
		return exitConfirm
	case pageapi.Timeout:
		return exitTimeout
	}
	return exitFailed
}

// endedWith is a command that answered and ended with an exit code of its own: failed, with its
// result as data (a page's cf.run says the same). nil for 0.
func (cl *cli) endedWith(name string, res *v1.InvokeCommandResponse) error {
	code := int(res.GetExitCode())
	if code == 0 {
		return nil
	}
	f := &failure{code: pageapi.Failed, msg: res.GetMessage(), exit: code, program: cl.passesExit, said: true}
	if js := res.GetResultJson(); js != "" && js != "null" {
		f.data = json.RawMessage(js)
	}
	if f.program {
		// Its last line says how the program ended, and the output before it is in the result.
		f.msg = f.msg[strings.LastIndexByte(f.msg, '\n')+1:]
	}
	f.msg = cmp.Or(f.msg, "ended with code "+strconv.Itoa(code))
	if cl.asJSON {
		fmt.Fprintf(cl.stderr, "code-foundry %s: %s\n", name, f.msg)
	}
	if f.program && code == exitOwn || !f.program && slices.Contains([]int{exitUsage, exitConfirm, exitTimeout}, code) {
		fmt.Fprintf(cl.stderr, "code-foundry %s: exited with code %d from what it ran, not a failure of code-foundry\n", name, code)
	}
	return f
}

// withResult is err, the failure of what the CLI does itself once a command has answered, with
// what the command did.
func withResult(err error, res *v1.InvokeCommandResponse) error {
	f := *failureOf(err)
	if js := res.GetResultJson(); js != "" && js != "null" {
		f.data = json.RawMessage(js)
	}
	return &f
}

// errorCode is why a call failed, from the answer of the daemon, as a window tells a page
// (gui/frontend/src/api/pageFailure.ts).
func errorCode(ce *connect.Error) pageapi.ErrorCode {
	for _, d := range ce.Details() {
		m, err := d.Value()
		if err != nil {
			continue
		}
		switch m := m.(type) {
		case *v1.PageCallFailure:
			return pageapi.ErrorCode(m.GetCode())
		case *v1.CommandFailed:
			return cmp.Or(pageapi.ErrorCode(m.GetCode()), pageapi.Failed)
		case *v1.ConfirmationRequired:
			return pageapi.ConfirmationRequired
		}
	}
	switch ce.Code() {
	case connect.CodeInvalidArgument:
		return pageapi.Invalid
	case connect.CodeNotFound:
		return pageapi.NotFound
	case connect.CodeFailedPrecondition:
		// A refusal that says nothing closer is one that the same call always gets
		// (internal/refuse): one that may pass says unavailable in its detail.
		return pageapi.NotApplicable
	case connect.CodeUnavailable:
		return pageapi.Unavailable
	case connect.CodeDeadlineExceeded:
		return pageapi.Timeout
	case connect.CodeResourceExhausted:
		if connect.IsWireError(ce) {
			return pageapi.Unavailable // rate limited, or as many as there may be
		}
		return pageapi.TooLarge // the answer, for this client
	case connect.CodeCanceled:
		return pageapi.Cancelled
	}
	return pageapi.Failed
}

// asks reports whether args set the yes/no flag called name, for a call that fails before its
// flags are read. What is after "--" is text.
func asks(args []string, name string) bool {
	on := false
	for _, a := range args {
		if a == "--" {
			break
		}
		flagName, v, given := strings.Cut(a, "=")
		if flagName != "-"+name && flagName != "--"+name {
			continue
		}
		on = true
		if given {
			on, _ = strconv.ParseBool(v)
		}
	}
	return on
}

// passes reports whether a call of the command that words start with ends with the exit code of
// a program, by its arguments as they were typed.
func passes(args []string) bool {
	words := strings.Join(leadingWords(args), ".") + "."
	for name, flagName := range programExits {
		if strings.HasPrefix(words, name+".") {
			return flagName == "" || asks(args, flagName)
		}
	}
	return false
}

// flagOn reports whether fs has the yes/no flag called name and it is set.
func flagOn(fs *flag.FlagSet, name string) bool {
	f := fs.Lookup(name)
	if f == nil {
		return false
	}
	on, err := strconv.ParseBool(f.Value.String())
	return err == nil && on
}
