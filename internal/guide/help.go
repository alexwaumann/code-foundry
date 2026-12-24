package guide

import (
	"fmt"
	"io"
	"strings"
	"text/tabwriter"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/paths"
)

// HelpStyle is who WriteHelp is for.
type HelpStyle int

const (
	// HelpFull is the CLI's text: every flag, then the flags every command takes.
	HelpFull HelpStyle = iota
	// HelpReference leaves the flags every command takes out: a reference listing many
	// commands states those once (WriteCommonFlags).
	HelpReference
	// HelpThread is the CLI's text inside a thread, where a model reads it and pays for each
	// byte: the common flags on one line.
	HelpThread
)

// WriteHelp writes a command's `code-foundry help <command>` text: name and title, the
// description, both usage forms, its flags, and the flags every command takes.
func WriteHelp(w io.Writer, cmd *v1.Command, style HelpStyle) {
	name := cmd.GetName()
	fmt.Fprintf(w, "%s - %s\n", name, cmd.GetTitle())
	if d := cmd.GetDescription(); d != "" {
		fmt.Fprintf(w, "\n%s\n", d)
	}
	pos := PositionalUsage(cmd)
	fmt.Fprintf(w, "\nUsage:\n  code-foundry %s%s [flags]\n  code-foundry %s%s [flags]\n",
		name, pos, strings.ReplaceAll(name, ".", " "), pos)

	tw := tabwriter.NewWriter(w, 0, 0, 2, ' ', 0)
	if args := cmd.GetArgs(); len(args) > 0 {
		fmt.Fprintln(tw, "\nFlags:")
		for _, a := range args {
			flag, detail := helpFlag(a), ArgDetail(a)
			if ph := ArgPlaceholder(a); len(ph) > maxHelpPlaceholder {
				// A long enum (every model) would push every description far right.
				flag = "--" + a.GetName() + " value"
				detail += " (one of: " + strings.ReplaceAll(ph, "|", ", ") + ")"
			}
			fmt.Fprintf(tw, "  %s\t%s\n", flag, detail)
		}
	}
	switch {
	case style == HelpFull:
		fmt.Fprintln(tw, "\nCommon flags:")
		writeCommonFlags(tw, cmd.GetRequiresConfirmation())
	case style == HelpThread:
		fmt.Fprintf(tw, "\n%s\n", threadCommonFlags(cmd.GetRequiresConfirmation()))
	case cmd.GetRequiresConfirmation():
		fmt.Fprintln(tw, "\nAsks for confirmation: --yes confirms (required without a terminal).")
	}
	_ = tw.Flush()
	writeKeybindings(w, cmd)
}

// writeKeybindings writes the chords of cmd, and of its calls that have their own.
func writeKeybindings(w io.Writer, cmd *v1.Command) {
	own := strings.Join(cmd.GetKeybindings(), ", ")
	var rows []string
	for _, r := range cmd.GetRows() {
		if kb := r.GetKeybindings(); len(kb) > 0 {
			rows = append(rows, fmt.Sprintf("  %s\t%s\n", r.GetCall(), strings.Join(kb, ", ")))
		}
	}
	switch {
	case len(rows) > 0:
		if own != "" {
			rows = append([]string{fmt.Sprintf("  %s\t%s\n", cmd.GetName(), own)}, rows...)
		}
		fmt.Fprintln(w, "\nKeybindings:")
		tw := tabwriter.NewWriter(w, 0, 0, 2, ' ', 0)
		fmt.Fprint(tw, strings.Join(rows, ""))
		_ = tw.Flush()
	case own != "":
		fmt.Fprintf(w, "\nKeybindings: %s\n", own)
	}
}

// maxHelpPlaceholder is the longest value placeholder WriteHelp puts in the flag column;
// a longer enum is "value" there and its values follow the description.
const maxHelpPlaceholder = 32

// helpFlag is a flag as WriteHelp's column shows it: "--until idle|attention",
// "--for string", and a bool "--sidebar[=false]" (a bool flag takes no separate word:
// `--sidebar false` is a flag and a stray word). A positional arg, which the CLI also takes
// as its flag, shows both: "<path>, --path path", as the usage line spells it first (a
// "--path (required)" alone read as if the word after the verb were not enough).
func helpFlag(a *v1.ArgSpec) string {
	flag := "--" + a.GetName() + " " + ArgPlaceholder(a)
	if a.GetType() == v1.ArgType_ARG_TYPE_BOOL {
		flag = "--" + a.GetName() + "[=false]"
	}
	if a.GetPositional() {
		return guideArg(a) + ", " + flag
	}
	return flag
}

// WriteCommonFlags writes the flags every command takes, as WriteHelp lists them
// (without --yes, which only commands that ask take).
func WriteCommonFlags(w io.Writer) {
	tw := tabwriter.NewWriter(w, 0, 0, 2, ' ', 0)
	writeCommonFlags(tw, false)
	_ = tw.Flush()
}

// threadCommonFlags is HelpThread's line for the flags every command takes.
func threadCommonFlags(confirm bool) string {
	if confirm {
		return "Common flags: --json, --yes (it asks first), --context-<thread|project|worktree|workspace|terminal>"
	}
	return "Common flags: --json, --context-<thread|project|worktree|workspace|terminal>"
}

func writeCommonFlags(tw io.Writer, confirm bool) {
	fmt.Fprintln(tw, "  --json\tprint the structured result as JSON")
	if confirm {
		fmt.Fprintln(tw, "  --yes\tdo not ask for confirmation (required without a terminal)")
	}
	fmt.Fprintln(tw, "  --context-terminal id\tactive terminal, for availability and defaults")
	fmt.Fprintln(tw, "  --context-thread id\tactive thread (default $"+paths.EnvThread+", set in a thread's Claude process)")
	fmt.Fprintln(tw, "  --context-project id\tactive project")
	fmt.Fprintln(tw, "  --context-worktree path\tactive worktree")
	fmt.Fprintln(tw, "  --context-workspace id\tactive workspace")
	fmt.Fprintln(tw, "  --context-pr owner/name#123\tactive pull request (a plugin command's pr arg defaults to it, else to the thread's)")
}

// PositionalUsage is " <key> [<value>]" for a command's positional args, "[<path>…]" for one
// that takes several.
func PositionalUsage(cmd *v1.Command) string {
	var sb strings.Builder
	for _, a := range cmd.GetArgs() {
		if !a.GetPositional() {
			continue
		}
		if a.GetRequired() {
			fmt.Fprintf(&sb, " %s", guideArg(a))
		} else {
			fmt.Fprintf(&sb, " [%s]", guideArg(a))
		}
	}
	return sb.String()
}
