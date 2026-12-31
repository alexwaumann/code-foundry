package command

import (
	"errors"
	"fmt"
)

// TakeoverError refuses a plugin package whose name another source's plugin has, or had and
// left its consent, secrets, data or threads behind. plugin.install answers it with
// the question whether to delete those, which --force answers.
type TakeoverError struct {
	Name     string
	From, To string // the two sources, in words
	Inherits string // what the new package would find, in words
}

func (e *TakeoverError) Error() string {
	return fmt.Sprintf("plugin %s came from %s, and a package from %s would inherit %s; "+
		"--force deletes them and starts it fresh (it asks for consent again), or run `code-foundry plugin uninstall %s --purge` first",
		e.Name, e.From, e.To, e.Inherits, e.Name)
}

// takeoverNote ends the description of a command that asks it.
const takeoverNote = " A name that another source's plugin has, or left its data behind under, is taken only after asking, " +
	"naming what is deleted; --yes does not answer that question (the command fails as without it), --force does."

// takeoverConfirm is the second-stage confirmation of command name after a takeover was refused:
// message is the question, or "" for one that says what the takeover deletes.
func takeoverConfirm(name string, e *TakeoverError, message string) *ConfirmError {
	var detail string
	if message == "" {
		message = "Replace " + e.Name + "?"
		detail = fmt.Sprintf("The one you have came from %s. The new one is from %s.\n\n"+
			"This deletes what the one you have keeps: %s. This cannot be undone.", e.From, e.To, e.Inherits)
	}
	return &ConfirmError{Command: name, Title: "Replace Plugin", Label: "Replace plugin", Message: message, Detail: detail, Args: forceArgs()}
}

// takeoverOf is the takeover err refuses, or nil for any other error.
func takeoverOf(err error) *TakeoverError {
	if t, ok := errors.AsType[*TakeoverError](err); ok {
		return t
	}
	return nil
}
