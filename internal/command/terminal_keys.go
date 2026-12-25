package command

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// What terminal.send types for --text and --keys: what a program of any terminal reads, as the
// user's keyboard would send it, and nothing waits for a prompt first.

// maxSendText bounds --text, in bytes: what a thread types by hand, not a file.
const maxSendText = 4096

// maxSendKeys bounds the keys of one --keys.
const maxSendKeys = 64

// keyBytes is what each key that --keys names sends: xterm's, in its normal cursor mode.
var keyBytes = map[string]string{
	"enter": "\r", "tab": "\t", "shift-tab": "\x1b[Z", "escape": "\x1b", "backspace": "\x7f", "delete": "\x1b[3~", "space": " ",
	"up": "\x1b[A", "down": "\x1b[B", "right": "\x1b[C", "left": "\x1b[D",
	"home": "\x1b[H", "end": "\x1b[F", "pageup": "\x1b[5~", "pagedown": "\x1b[6~",
}

// keyOf is what key name sends; ctrl-a to ctrl-z are the control characters.
func keyOf(name string) (string, bool) {
	if b, ok := keyBytes[name]; ok {
		return b, true
	}
	if l, ok := strings.CutPrefix(name, "ctrl-"); ok && len(l) == 1 && l[0] >= 'a' && l[0] <= 'z' {
		return string(rune(l[0] - 'a' + 1)), true
	}
	return "", false
}

// typed is what a call of terminal.send types by hand: its bytes, what the user reads of it,
// and the argument it came in.
type typed struct {
	data       []byte
	shown, arg string
}

// typedInput is the --text or --keys of a call; arg "" for neither, which runs a line. One of
// --run, --text and --keys at most.
func typedInput(a Args) (typed, error) {
	given := 0
	for _, n := range []string{"run", "text", "keys"} {
		if a.String(n) != "" {
			given++
		}
	}
	if given > 1 {
		return typed{}, InvalidArg("text", "pass one of --run, --text and --keys")
	}
	if text := a.String("text"); text != "" {
		if len(text) > maxSendText {
			return typed{}, InvalidArg("text", "%d bytes, over %d: type it in parts, or write it to a file", len(text), maxSendText)
		}
		text = strings.ReplaceAll(text, "\r\n", "\n")
		for _, r := range text {
			if (r < 0x20 && r != '\t' && r != '\n') || r == 0x7f {
				return typed{}, InvalidArg("text", "the text has a control character (%U): press it with --keys", r)
			}
		}
		return typed{data: []byte(strings.ReplaceAll(text, "\n", "\r")), shown: text, arg: "text"}, nil
	}
	names := strings.Fields(strings.ToLower(a.String("keys")))
	if len(names) == 0 {
		return typed{}, nil
	}
	if len(names) > maxSendKeys {
		return typed{}, InvalidArg("keys", "%d keys, over %d", len(names), maxSendKeys)
	}
	var b strings.Builder
	for _, n := range names {
		k, ok := keyOf(n)
		if !ok {
			return typed{}, InvalidArg("keys", "no key %q: enter, tab, shift-tab, escape, backspace, delete, space, up, down, left, right, home, end, pageup, pagedown, or ctrl-a to ctrl-z", n)
		}
		b.WriteString(k)
	}
	return typed{data: []byte(b.String()), shown: strings.Join(names, " "), arg: "keys"}, nil
}

// typeTarget is the terminal that --text and --keys go to: any of the app's that still runs.
func typeTarget(ctx context.Context, terms TerminalBackend, id string) (*v1.Terminal, error) {
	if id == "" {
		return nil, InvalidArg("terminal", "name a terminal")
	}
	res, err := terms.List(ctx)
	if err != nil {
		return nil, err
	}
	i := slices.IndexFunc(res, func(t *v1.Terminal) bool { return t.GetId() == id })
	switch {
	case i < 0:
		return nil, connect.NewError(connect.CodeNotFound, fmt.Errorf("no terminal %s", id))
	case res[i].GetState() == v1.TerminalState_TERMINAL_STATE_EXITED:
		return nil, connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("terminal %s has exited", id))
	}
	return res[i], nil
}
