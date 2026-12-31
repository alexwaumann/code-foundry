package command

import (
	"context"
	"fmt"
	"strconv"
	"strings"
	"unicode/utf8"
)

// unnamedAskMax bounds an unnamed caller's question so all of it fits the dialog without
// scrolling: what runs is never below the fold. Past it the call is refused, not cut, since
// a cut call is not what the user would be agreeing to.
const unnamedAskMax = 800

// Unnamed reports whether the caller did not say who it is (internal/api marks it
// OriginUnknown; an origin this daemon does not know counts too). Invoke asks before any
// command such a caller runs that is not read-only, showing the call. Everybody else, a
// trusted page and a plugin included, is asked only what a command asks of everybody
// (Command.Confirm).
func (c Context) Unnamed() bool {
	switch c.Origin {
	case originApp, OriginCLI, OriginPlugin, OriginPage:
		return false
	}
	return true
}

// unnamedQuestion is the confirmation an unnamed caller's call needs: the call as it will
// run, every value quoted, so a value cannot draw lines of its own in the dialog.
func (c *Command) unnamedQuestion(ctx context.Context, uctx Context, a Args) error {
	msg := "Run this?\n" + c.callLine(a)
	if c.CallDetail != nil {
		detail, err := c.CallDetail(ctx, uctx, a)
		if err != nil {
			return err
		}
		if detail != "" {
			msg += "\n" + detail
		}
	}
	if err := c.unnamedAskFits(msg); err != nil {
		return err
	}
	return &ConfirmError{Command: c.Name, Title: c.titleFor(a), Message: msg, Label: "Allow"}
}

// unnamedConfirm is a Confirm command's question to an unnamed caller: its own words, in
// which a value that would draw lines of its own shows quoted, and then the call, since
// the words alone need not say what its flags do.
func (c *Command) unnamedConfirm(ce *ConfirmError, a Args) error {
	for _, s := range c.Args {
		v, ok := a.vals[s.Name].(string)
		if !ok || v == "" {
			continue
		}
		if q := strconv.Quote(v); q[1:len(q)-1] != v {
			ce.Message = strings.ReplaceAll(ce.Message, v, q)
			ce.Detail = strings.ReplaceAll(ce.Detail, v, q)
		}
	}
	ce.Detail = strings.TrimPrefix(ce.Detail+"\n"+c.callLine(a), "\n")
	return c.unnamedAskFits(ce.Text())
}

// unnamedAskFits refuses a question too long to show whole (unnamedAskMax).
func (c *Command) unnamedAskFits(msg string) error {
	if n := utf8.RuneCountInString(msg); n > unnamedAskMax {
		return Failed(fmt.Errorf("%s: this call is too long to show the user (%d characters, at most %d)", c.Name, n, unnamedAskMax))
	}
	return nil
}

// callLine is the call in the CLI's words: the verb and each arg with a value, defaults
// and context included, since they are part of what runs.
func (c *Command) callLine(a Args) string {
	var sb strings.Builder
	sb.WriteString(c.Name)
	for _, s := range c.Args {
		v, ok := a.vals[s.Name]
		if !ok {
			continue
		}
		switch x := v.(type) {
		case bool:
			if x {
				sb.WriteString(" --" + s.Name)
			} else {
				sb.WriteString(" --" + s.Name + "=false")
			}
		case int:
			sb.WriteString(" --" + s.Name + " " + strconv.Itoa(x))
		case string:
			switch {
			case s.ShowSize && a.Given(s.Name):
				sb.WriteString(" --" + s.Name + " <" + byteSize(len(x)) + ">")
			case x != "":
				sb.WriteString(" --" + s.Name + " " + strconv.Quote(x))
			}
		}
	}
	return sb.String()
}
