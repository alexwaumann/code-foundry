package command

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"strconv"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// ErrNeedsConfirmation is wrapped by *ConfirmError. internal/api maps it to
// FailedPrecondition with a codefoundry.v1.ConfirmationRequired detail.
var ErrNeedsConfirmation = errors.New("confirmation required")

// ConfirmError is returned by Invoke for a command with Confirm set when the caller did
// not pass Confirmed(). Message is the rendered Confirm template.
//
// A command's Run may return one too, with Args set, after the user confirmed it once: a
// second-stage confirmation (removing a worktree turned out to delete uncommitted work).
// If the user agrees, the client invokes again with Args merged over its args and
// confirmed set. Clients never accept one on the user's behalf: the CLI's --yes does
// not and nor does Yes, so an agent passes the flag (--force) itself.
type ConfirmError struct {
	Command string
	Title   string
	// Message is the question ("Remove “Fix resize race”?"), the title of the GUI's dialog.
	Message string
	// Detail is the text under the question (Command.ConfirmDetail), "" for none.
	Detail string
	// Label is the confirm button's words when the command names them
	// (Command.ConfirmLabel); empty, clients derive them from Title.
	Label string
	// Tone is how the GUI draws the question (Command.ConfirmTone); empty, a warning.
	Tone string
	// Args are merged over the caller's args on the re-invoke (second stage only).
	Args map[string]string
	// Declined is what the command already did and answers when the user declines a
	// second-stage confirmation; nil when declining leaves nothing done (the CLI's
	// --yes then fails with Message).
	Declined *Result
	// Bind are args a command's own (first-stage) confirmation asks the re-invoke to
	// carry, binding the yes to what was shown (Command.BindConfirm). Unlike Args they are
	// not a second stage: clients still use the command's own presenter.
	Bind map[string]string
	// Consent is a plugin's consent question in parts when they word Message
	// (Command.ConsentParts); nil otherwise.
	Consent *v1.PluginConsent
}

// ConfirmDigest is the digest of a confirmation message that Command.BindConfirm
// carries: a store compares it with the digest of what it would ask now.
func ConfirmDigest(message string) string {
	sum := sha256.Sum256([]byte(message))
	return hex.EncodeToString(sum[:16])
}

func (e *ConfirmError) Error() string { return e.Text() }

// Text is the question and the text under it, a line apart: what the CLI prints, and what a
// digest of the question binds (Command.BindConfirm).
func (e *ConfirmError) Text() string {
	if e.Detail == "" {
		return e.Message
	}
	return e.Message + "\n" + e.Detail
}

// Unwrap makes errors.Is(err, ErrNeedsConfirmation) true.
func (e *ConfirmError) Unwrap() error { return ErrNeedsConfirmation }

// confirmPlaceholder matches {arg-name} in a Confirm template.
var confirmPlaceholder = regexp.MustCompile(`\{([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\}`)

// validateConfirm checks that every placeholder in tmpl names one of specs.
func validateConfirm(tmpl string, specs []ArgSpec) error {
	for _, m := range confirmPlaceholder.FindAllStringSubmatch(tmpl, -1) {
		if !hasSpec(specs, m[1]) {
			return fmt.Errorf("confirm template names unknown arg %q", m[1])
		}
	}
	return nil
}

func hasSpec(specs []ArgSpec, name string) bool {
	for _, s := range specs {
		if s.Name == name {
			return true
		}
	}
	return false
}

// renderConfirm replaces each {arg} in tmpl with the arg's value (after defaults and
// context). Absent bools render as "false", other absent args as "(none)".
func renderConfirm(tmpl string, specs []ArgSpec, a Args) string {
	return confirmPlaceholder.ReplaceAllStringFunc(tmpl, func(m string) string {
		name := m[1 : len(m)-1]
		switch v := a.vals[name].(type) {
		case string:
			if v != "" {
				return v
			}
		case bool:
			return strconv.FormatBool(v)
		case int:
			return strconv.Itoa(v)
		case nil:
			for _, s := range specs {
				if s.Name == name && s.Type == Bool {
					return "false"
				}
			}
		}
		return "(none)"
	})
}

// InvokeOption modifies one Invoke call.
type InvokeOption func(*invokeOptions)

// invokeOptions is what a call says to its command's question before anybody asks it.
type invokeOptions struct {
	confirmed bool
	yes       string
	// allowed: the user allowed this very call in the queue (Allowed).
	allowed bool
	// ask: the call opens the command's dialog in the app (Ask).
	ask bool
	// pick: the call has the user pick in the command's picker, and answers with what they picked (Pick).
	pick bool
	// inDialog: the caller hands the command's question to the user, and a command with a dialog
	// of its own asks it there (InDialog).
	inDialog bool
	// wayBack: the call puts back this part of a change (undo.run), and records no undo itself.
	wayBack *undo.Part
	// dry: the call goes as far as its question and runs nothing (wouldAsk).
	dry bool
}

// InDialog is a caller that hands the command's question to the user (a plugin's host/invoke with
// confirm "ask"). A command that has a dialog of its own in the app asks it there, filled in with
// the call, and the call waits for what the user does there, as one with ask does: a merge is asked
// in the merge dialog wherever it starts, where the user sees what they merge, and the caller hears
// what came of it. Any other question is the caller's as before (*ConfirmError).
func InDialog() InvokeOption { return func(o *invokeOptions) { o.inDialog = true } }

// Confirmed marks the call as confirmed by the user, so commands with Confirm run.
func Confirmed(yes bool) InvokeOption {
	return func(o *invokeOptions) { o.confirmed = yes }
}

// Yes says yes up front to the command's own question, as the CLI's --yes does, for code the
// user trusts: a page, a plugin or a button of one. by is who says it, for the log; "" says
// nothing. Nobody was asked, so it answers less than Confirmed: a command with Consent still
// asks, and so does any command of a caller that did not say who it is (Context.Unnamed).
func Yes(by string) InvokeOption {
	return func(o *invokeOptions) {
		if by != "" {
			o.yes = by
		}
	}
}

// answered reports whether the call's command is to run without its question.
func (o invokeOptions) answered() bool { return o.confirmed || o.yes != "" }

// passOn is o for another call that the command makes for the same caller.
func (o invokeOptions) passOn() InvokeOption { return func(to *invokeOptions) { *to = o } }

type answerKey struct{}

// answerIn is how the Invoke that runs a command was answered, for a command that runs another
// for the caller and passes the answer on (plugin.act pressing a view's command button). What a
// Yes does not answer there is asked there.
func answerIn(ctx context.Context) invokeOptions {
	o, _ := ctx.Value(answerKey{}).(invokeOptions)
	return o
}

// ConfirmedIn reports whether the Invoke that runs a command was answered before it ran: the
// user agreed (Confirmed(true)), or the caller said yes up front (Yes).
func ConfirmedIn(ctx context.Context) bool { return answerIn(ctx).answered() }

// ConfirmToneSuccess is Command.ConfirmTone for a step forward the user asked for (a
// merge): the GUI asks in the success tone instead of a warning's.
const ConfirmToneSuccess = "success"

// ConfirmToneNeutral is Command.ConfirmTone for a change that loses nothing (switching how
// threads open): the GUI asks without a warning's look.
const ConfirmToneNeutral = "neutral"

// confirmTones are the tones Command.ConfirmTone may name.
var confirmTones = []string{ConfirmToneSuccess, ConfirmToneNeutral}
