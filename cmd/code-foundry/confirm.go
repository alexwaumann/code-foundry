package main

import (
	"bufio"
	"cmp"
	"context"
	"errors"
	"flag"
	"fmt"
	"maps"
	"os"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"connectrpc.com/connect"
	"golang.org/x/sys/unix"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// stdinIsTerminal reports whether stdin and stderr are terminals, so a prompt can be
// shown and answered.
func stdinIsTerminal() bool { return areTerminals(os.Stdin, os.Stderr) }

// areTerminals asks each file for its terminal settings: /dev/null, a script's usual
// stdin, is a character device too.
func areTerminals(files ...*os.File) bool {
	for _, f := range files {
		if _, err := unix.IoctlGetTermios(int(f.Fd()), unix.TIOCGETA); err != nil {
			return false
		}
	}
	return true
}

// confirmationOf returns the ConfirmationRequired detail of an Invoke error, or nil.
func confirmationOf(err error) *v1.ConfirmationRequired {
	var ce *connect.Error
	if !errors.As(err, &ce) || ce.Code() != connect.CodeFailedPrecondition {
		return nil
	}
	for _, d := range ce.Details() {
		if m, derr := d.Value(); derr == nil {
			if cr, ok := m.(*v1.ConfirmationRequired); ok {
				return cr
			}
		}
	}
	return nil
}

// maxConfirmStages bounds how many confirmations one invoke asks (the command's own,
// then a second stage such as deleting uncommitted work).
const maxConfirmStages = 3

// opens is what a call opens in the app for the user to answer: the command's dialog (--ask) or
// its picker (--pick).
type opens struct{ ask, pick bool }

// invoke calls the command, asking for confirmation when the daemon requires it: on a
// terminal the user is prompted and the command re-invoked with confirmed set (and a
// second-stage confirmation's args merged in); otherwise the message is printed with a
// pointer to --yes (exit 3). --yes never answers a second-stage confirmation (one with
// args, e.g. deleting uncommitted work): the command's declined result stands when it
// has one, else it fails pointing at the flag (--force) to pass on purpose.
func (cl *cli) invoke(ctx context.Context, cmd *v1.Command, uctx *v1.UiContext, vals map[string]string, yes bool, in opens) (*v1.InvokeCommandResponse, error) {
	c, err := cl.daemon(ctx)
	if err != nil {
		return nil, err
	}
	name := cmd.GetName()
	req := &v1.InvokeCommandRequest{Name: name, Context: uctx, Args: vals, Confirmed: yes, Ask: in.ask, Pick: in.pick}
	var stdin *bufio.Reader
	for stage := 0; ; stage++ {
		res, err := c.Command.Invoke(ctx, connect.NewRequest(req))
		if err == nil {
			return res.Msg, nil
		}
		if ctx.Err() != nil {
			return nil, cl.interrupted(cmd, vals)
		}
		if connLost(ctx, err) {
			return nil, fmt.Errorf("%s: %w", name, errConnLost)
		}
		cr := confirmationOf(err)
		if cr == nil || stage >= maxConfirmStages {
			return nil, cl.invokeFailed(name, err)
		}
		escalates := len(cr.GetArgs()) > 0
		if escalates && cr.GetCommand() != name {
			// A command run for this one (a notification's action) asks again: its args are
			// not this command's to merge.
			return nil, cl.unanswered(name, cr, fmt.Sprintf("Run %s itself to answer this.", cr.GetCommand()))
		}
		if escalates && yes {
			return cl.notAnsweredByYes(name, cr)
		}
		if yes {
			// The daemon takes a thread's --yes for an ordinary "are you sure" only: this one is
			// the user's to answer.
			return nil, cl.unanswered(name, cr, "--yes does not answer this here: only the user can, in the app or in their own terminal.")
		}
		if cl.interactive == nil || !cl.interactive() || cl.stdin == nil {
			if escalates {
				return cl.notAnsweredByYes(name, cr)
			}
			return nil, cl.unanswered(name, cr, "Re-run with --yes to confirm.")
		}
		if cr.GetDetail() == "" {
			fmt.Fprintf(cl.stderr, "%s [y/N] ", cr.GetMessage())
		} else {
			fmt.Fprintf(cl.stderr, "%s\n[y/N] ", confirmText(cr))
		}
		if stdin == nil {
			stdin = bufio.NewReader(cl.stdin)
		}
		answer, _ := stdin.ReadString('\n')
		if a := strings.ToLower(strings.TrimSpace(answer)); a != "y" && a != "yes" {
			if d := cr.GetDeclined(); d != nil {
				return d, nil
			}
			return nil, cl.failedWith(name, pageapi.Declined, "canceled")
		}
		req.Confirmed = true
		if escalates {
			req.Args = mergeArgs(req.Args, cr.GetArgs())
		}
		if b := cr.GetBind(); len(b) > 0 && cr.GetCommand() == name {
			// Binds the yes to the message just shown (plugin consent's digest).
			req.Args = mergeArgs(req.Args, b)
		}
	}
}

// unanswered is a command that asks first and got no answer: nothing was done (exit 3). how
// says what answers it.
func (cl *cli) unanswered(name string, cr *v1.ConfirmationRequired, how string) error {
	return cl.failedWith(name, pageapi.ConfirmationRequired, confirmText(cr)+"\n"+how)
}

// confirmText is the question and, on the lines under it, its detail.
func confirmText(cr *v1.ConfirmationRequired) string {
	if cr.GetDetail() == "" {
		return cr.GetMessage()
	}
	return cr.GetMessage() + "\n" + cr.GetDetail()
}

// mergeArgs returns a copy of args with over merged in.
func mergeArgs(args, over map[string]string) map[string]string {
	merged := maps.Clone(args)
	if merged == nil {
		merged = map[string]string{}
	}
	maps.Copy(merged, over)
	return merged
}

// notAnsweredByYes handles a second-stage confirmation the user was not asked (--yes,
// or no terminal): the declined result when the command has one, with a note on
// stderr, else the message and the flags that answer it (exit 3).
func (cl *cli) notAnsweredByYes(name string, cr *v1.ConfirmationRequired) (*v1.InvokeCommandResponse, error) {
	flags := argFlags(cr.GetArgs())
	if d := cr.GetDeclined(); d != nil {
		fmt.Fprintf(cl.stderr, "code-foundry %s: this was not asked, so nothing more was done (--yes does not answer it; %s does):\n%s\n",
			name, flags, confirmText(cr))
		return d, nil
	}
	return nil, cl.unanswered(name, cr, fmt.Sprintf("--yes does not answer this; re-run with %s to.", flags))
}

// argFlags renders args as the CLI flags that pass them: "--force", "--mode=x".
func argFlags(args map[string]string) string {
	out := make([]string, 0, len(args))
	for _, k := range slices.Sorted(maps.Keys(args)) {
		if v := args[k]; v == "true" {
			out = append(out, "--"+k)
		} else {
			out = append(out, "--"+k+"="+v)
		}
	}
	return strings.Join(out, " ")
}

// parseWithPositionals parses flags that may be interleaved with bare words
// (`settings set --json key value`) and returns the words. "--" ends flags. A negative
// number ("-1", "-0.5") or a dash word with a space in it ("--json now prints JSON", a
// report's summary) is a word, not a flag, unless it is the value of the flag before it
// (`thread edit --budget -1`).
func (cl *cli) parseWithPositionals(fs *flag.FlagSet, args []string) ([]string, error) {
	var words []string
	for {
		if i := dashWord(fs, args); i >= 0 {
			head, err := cl.parseWithPositionals(fs, args[:i])
			if err != nil {
				return nil, err
			}
			words = append(append(words, head...), args[i])
			args = args[i+1:]
			continue
		}
		if err := fs.Parse(args); err != nil {
			if errors.Is(err, flag.ErrHelp) {
				return nil, errHelp
			}
			return nil, saidUsage(err.Error())
		}
		rest := fs.Args()
		if n := len(args) - len(rest); n > 0 && args[n-1] == "--" {
			// The flag package ate the "--" that ended its flags: the rest are words.
			return append(words, rest...), nil
		}
		args = rest
		if len(args) == 0 {
			return words, nil
		}
		if args[0] == "--" {
			return append(words, args[1:]...), nil
		}
		words, args = append(words, args[0]), args[1:]
	}
}

// dashWord is the index of the first word in args the flag package would take for a
// flag, or -1: a negative number, or a dash word whose name has a space in it (no flag's
// does). It stops at "--"; a word right after a flag that takes a value (--usd -1) is
// that flag's.
func dashWord(fs *flag.FlagSet, args []string) int {
	for i, a := range args {
		if a == "--" {
			return -1
		}
		if (!negativeNumber.MatchString(a) && !spacedDash(a)) || (i > 0 && takesValue(fs, args[i-1])) {
			continue
		}
		return i
	}
	return -1
}

// spacedDash: a starts with "-" and its name (before any "=value") has white space, so
// it is text ("--json now prints JSON"), not a flag.
func spacedDash(a string) bool {
	if !strings.HasPrefix(a, "-") {
		return false
	}
	name, _, _ := strings.Cut(strings.TrimLeft(a, "-"), "=")
	return strings.ContainsFunc(name, unicode.IsSpace)
}

var negativeNumber = regexp.MustCompile(`^-[0-9]+(\.[0-9]*)?$|^-\.[0-9]+$`)

// takesValue: tok is a defined flag without "=value" whose value is the next arg (not a
// bool flag).
func takesValue(fs *flag.FlagSet, tok string) bool {
	if !strings.HasPrefix(tok, "-") || strings.Contains(tok, "=") || negativeNumber.MatchString(tok) {
		return false
	}
	f := fs.Lookup(strings.TrimLeft(tok, "-"))
	if f == nil {
		return false
	}
	b, ok := f.Value.(interface{ IsBoolFlag() bool })
	return !ok || !b.IsBoolFlag()
}

// assignPositionals gives each word to the positional arg it is for (command.TakesWord: the next
// one not already set by its flag, but a direction and not an id for `pane focus left`); a
// repeatable one takes every word left, after what its flag set. Words left over are an error,
// which names the id flag they were probably meant for (idFlagHint).
func (cl *cli) assignPositionals(fs *flag.FlagSet, flags []*argFlag, words []string) error {
	var took []*argFlag // the positionals given a word
	for len(words) > 0 {
		at := command.TakesWord(positionalWords(flags), words[0])
		if at < 0 {
			break
		}
		f := flags[at]
		took = append(took, f)
		if f.spec.GetRepeatable() {
			// It and the repeatable positionals after it take the words in turn: those that no flag
			// set, so that `settings set key --value v` gives the word to key. When flags set them
			// all, the words follow what the flags gave, in turn. The command checks that the
			// counts match (settings.set: splitSettingPairs).
			group := []*argFlag{f}
			for _, g := range flags[at+1:] {
				if g.spec.GetPositional() && g.spec.GetRepeatable() {
					group = append(group, g)
				}
			}
			turn := slices.DeleteFunc(slices.Clone(group), func(g *argFlag) bool { return g.set })
			if len(turn) == 0 {
				turn = group
			}
			if len(words)%len(turn) != 0 {
				names := make([]string, len(turn))
				for i, g := range turn {
					names[i] = g.spec.GetName()
				}
				err := fmt.Errorf("give the words in turns of %s", strings.Join(names, " "))
				fmt.Fprintf(cl.stderr, "%s: %v\n", fs.Name(), err)
				return saidUsage(err.Error())
			}
			if len(group) > 1 && len(words) == len(turn) && !slices.ContainsFunc(turn, func(g *argFlag) bool { return g.set }) {
				// One turn: each value whole, a line break and all (settings set key "a\nb").
				for i, g := range turn {
					g.value, g.set = words[i], true
				}
				return nil
			}
			for i, w := range words {
				if err := turn[i%len(turn)].Set(w); err != nil {
					fmt.Fprintf(cl.stderr, "%s: %v\n", fs.Name(), err)
					return saidUsage(err.Error())
				}
			}
			return nil
		}
		n := 1
		if f.spec.GetRest() {
			n = len(words) // the last positional: every word left, joined by spaces
		}
		_ = f.Set(strings.Join(words[:n], " "))
		words = words[n:]
	}
	if len(words) > 0 {
		hint := cmp.Or(switchHint(flags, words), enumFlagHint(flags, words), idFlagHint(flags, took, words))
		return cl.strayArgs(fs, words, hint)
	}
	return nil
}

func positionalWords(flags []*argFlag) []command.PositionalWord {
	out := make([]command.PositionalWord, len(flags))
	for i, f := range flags {
		out[i] = command.PositionalWord{
			Positional: f.spec.GetPositional(), Given: f.set && !f.spec.GetRepeatable(),
			ID: f.spec.GetId(), Choices: f.spec.GetEnumValues(),
		}
	}
	return out
}

// switchHint names the unset yes/no flag a stray word is the name of: `thread
// subscriptions s-1 all` says " (did you mean --all?)".
func switchHint(flags []*argFlag, rest []string) string {
	for _, f := range flags {
		if !f.set && f.spec.GetType() == v1.ArgType_ARG_TYPE_BOOL && f.spec.GetName() == rest[0] {
			return fmt.Sprintf(" (did you mean --%s?)", rest[0])
		}
	}
	return ""
}

// enumFlagHint names the flag a stray word was meant for when it is a value of exactly
// one unset enum flag: `command.list app.status read` says " (did you mean --kind read?)".
func enumFlagHint(flags []*argFlag, rest []string) string {
	var hit *argFlag
	for _, f := range flags {
		if f.set || f.spec.GetType() != v1.ArgType_ARG_TYPE_ENUM || !slices.Contains(f.spec.GetEnumValues(), rest[0]) {
			continue
		}
		if hit != nil {
			return ""
		}
		hit = f
	}
	if hit == nil {
		return ""
	}
	return fmt.Sprintf(" (did you mean --%s %s?)", hit.spec.GetName(), rest[0])
}

// idFlagHint guesses which flag stray words were meant for when exactly one id flag is
// unset (not counting one the CLI fills from the environment): " (did you mean --id
// 8f3a?)". When a positional took the first word (`thread send 8f3a "hello"`: the id
// became the text), that word is the likely id.
func idFlagHint(flags, took []*argFlag, rest []string) string {
	var id *argFlag
	for _, f := range flags {
		if !f.spec.GetId() || f.spec.GetPositional() || f.set || f.spec.GetDefaultToThreadEnv() {
			continue
		}
		if id != nil {
			return ""
		}
		id = f
	}
	if id == nil {
		return ""
	}
	name := id.spec.GetName()
	if len(took) > 0 {
		return fmt.Sprintf(" (the first word is the %s; did you mean --%s %s?)", took[0].spec.GetName(), name, took[0].value)
	}
	return fmt.Sprintf(" (did you mean --%s %s?)", name, rest[0])
}
