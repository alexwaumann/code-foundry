package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"text/tabwriter"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/client"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/guide"
	"github.com/alexwaumann/code-foundry/internal/paths"
)

// User-facing verbs are generated at runtime from the daemon's CommandService.List, so
// a new command never needs a CLI edit. A command is invoked by its dotted name
// ("terminal.new") or by the same segments as separate words ("terminal new"). Its
// ArgSpecs become flags; every generated verb also has --json and --context-* flags.

// quietHelp turns errHelp (usage already printed for -h) into success.
func quietHelp(err error) error {
	if errors.Is(err, errHelp) {
		return nil
	}
	return err
}

// contextFlags are the --context-* flags that set UiContext for availability checks
// and context-defaulted args.
type contextFlags struct {
	terminal, thread, project, worktree, workspace, pr string
}

// overrides reports whether an explicit --context-* flag stands in for a context-bound
// arg that defaults to the working directory: a path arg is the worktree, a string arg
// the project (project.github.publish).
func (cf *contextFlags) overrides(s *v1.ArgSpec) bool {
	if s.GetType() == v1.ArgType_ARG_TYPE_PATH {
		return cf.worktree != ""
	}
	return cf.project != ""
}

// addContextFlags adds the --context-* flags. --context-thread defaults to
// $CODE_FOUNDRY_THREAD, which the daemon sets in every thread's Claude process, so a
// thread's agent running `code-foundry terminal new` or `action run` acts for its own
// thread (its terminal tabs, linked to it). --context-thread= (empty) opts out.
func (cl *cli) addContextFlags(fs *flag.FlagSet) *contextFlags {
	cf := &contextFlags{}
	fs.StringVar(&cf.terminal, "context-terminal", "", "active terminal `id`")
	fs.StringVar(&cf.thread, "context-thread", cl.threadEnv(), "active thread `id` (default $"+paths.EnvThread+")")
	fs.StringVar(&cf.project, "context-project", "", "active project `id`")
	fs.StringVar(&cf.worktree, "context-worktree", "", "active worktree `path`")
	fs.StringVar(&cf.workspace, "context-workspace", "", "active workspace `id`")
	fs.StringVar(&cf.pr, "context-pr", "", "active pull request `owner/name#123`")
	return cf
}

// env reads an environment variable through cl.getenv; "" without one.
func (cl *cli) env(key string) string {
	if cl.getenv == nil {
		return ""
	}
	return strings.TrimSpace(cl.getenv(key))
}

// threadEnv is --context-thread's default: $CODE_FOUNDRY_THREAD.
func (cl *cli) threadEnv() string { return cl.env(paths.EnvThread) }

// inThread reports whether a thread's Claude process runs this CLI: only there does the
// daemon set both the thread id and the endpoint. A thread's action runs have the id alone
// and may be a person's terminal; plugins and search runs have the endpoint alone.
func (cl *cli) inThread() bool { return cl.threadEnv() != "" && cl.env(paths.EnvEndpoint) != "" }

// helpStyle is the help a model pays for inside a thread, the whole text anywhere else.
func (cl *cli) helpStyle() guide.HelpStyle {
	if cl.inThread() {
		return guide.HelpThread
	}
	return guide.HelpFull
}

func (cl *cli) uiContext(cf *contextFlags) (*v1.UiContext, error) {
	wt, err := cl.absPath(cf.worktree)
	if err != nil {
		return nil, err
	}
	pr := cf.pr
	if pr != "" {
		if pr, err = command.NormalizePullRequestRef(pr); err != nil {
			return nil, fmt.Errorf("--context-pr: %w", err)
		}
	}
	return &v1.UiContext{
		ActivePullRequest:  pr,
		ActiveTerminalId:   cf.terminal,
		ActiveThreadId:     cf.thread,
		ActiveProjectId:    cf.project,
		ActiveWorktreePath: wt,
		ActiveWorkspaceId:  cf.workspace,
		Origin:             v1.CallOrigin_CALL_ORIGIN_CLI,
	}, nil
}

// absPaths is absPath for an arg's value: a repeatable path's are joined by newlines.
func (cl *cli) absPaths(v string, repeatable bool) (string, error) {
	if !repeatable {
		return cl.absPath(v)
	}
	paths := strings.Split(v, "\n")
	for i, p := range paths {
		abs, err := cl.absPath(p)
		if err != nil {
			return "", err
		}
		paths[i] = abs
	}
	return strings.Join(paths, "\n"), nil
}

// absPath makes a relative path absolute against the CLI's cwd; the daemon's cwd is /.
// Empty and ~-prefixed paths are passed through (the daemon expands ~).
func (cl *cli) absPath(p string) (string, error) {
	if p == "" || filepath.IsAbs(p) || strings.HasPrefix(p, "~") {
		return p, nil
	}
	wd, err := cl.getwd()
	if err != nil {
		return "", fmt.Errorf("resolve %q: %w", p, err)
	}
	return filepath.Join(wd, p), nil
}

// relativeRef reports whether an id arg's value is written as a relative path: ".",
// "..", or one starting "./" or "../".
func relativeRef(v string) bool {
	return v == "." || v == ".." || strings.HasPrefix(v, "./") || strings.HasPrefix(v, "../")
}

// argFlag is a flag.Value for one ArgSpec that remembers whether it was set, so unset
// flags are omitted and the daemon applies defaults.
type argFlag struct {
	spec  *v1.ArgSpec
	value string
	set   bool
}

func (f *argFlag) String() string { return f.value }

func (f *argFlag) Set(s string) error {
	if f.spec.GetRepeatable() && strings.Contains(s, "\n") {
		return fmt.Errorf("--%s cannot hold a newline, which separates its repeated values: %q", f.spec.GetName(), s)
	}
	if f.set && f.spec.GetRepeatable() {
		// A repeatable flag's values travel joined by newlines (thread subscribe --arg).
		f.value += "\n" + s
		return nil
	}
	f.value, f.set = s, true
	return nil
}

// IsBoolFlag lets bool args be given as bare --force.
func (f *argFlag) IsBoolFlag() bool { return f.spec.GetType() == v1.ArgType_ARG_TYPE_BOOL }

// resolveCommand finds the command named by the longest prefix of words, joined with
// dots. It returns the command and how many words it consumed. When no prefix names a
// command, a prefix naming a domain with a "show" command runs that: `code-foundry
// usage` is usage.show (command names have at least two segments).
func resolveCommand(cmds []*v1.Command, words []string) (*v1.Command, int) {
	for _, suffix := range []string{"", ".show"} {
		for n := len(words); n > 0; n-- {
			name := strings.Join(words[:n], ".") + suffix
			for _, c := range cmds {
				if c.GetName() == name {
					return c, n
				}
			}
		}
	}
	return nil, 0
}

// leadingWords returns the positional tokens before the first flag.
func leadingWords(args []string) []string {
	for i, a := range args {
		if !isWord(a) {
			return args[:i]
		}
	}
	return args
}

// lookup connects to the daemon and resolves args to a command.
func (cl *cli) lookup(ctx context.Context, args []string) (*v1.Command, []string, error) {
	c, err := cl.daemon(ctx)
	if err != nil {
		return nil, nil, err
	}
	cmds, err := c.ListCommands(ctx, nil, true)
	if err != nil {
		return nil, nil, err
	}
	cmd, rest, err := cl.lookupIn(cmds, args)
	return cmd, rest, cl.unknown(ctx, c, err)
}

// unknownCommand is lookupIn's error for words that name no command.
type unknownCommand struct{ words []string }

func (u *unknownCommand) Error() string {
	return "unknown command " + strconv.Quote(strings.Join(u.words, " "))
}

// unknown reports an unknownCommand, and passes any other error on. The daemon may know
// why the command is not there (a plugin's that is disabled or needs an update: what to do,
// exit 1), else the name is a mistake (exit 2).
func (cl *cli) unknown(ctx context.Context, c *client.Client, err error) error {
	var u *unknownCommand
	if !errors.As(err, &u) {
		return err
	}
	if why, werr := c.MissingCommand(ctx, strings.Join(u.words, ".")); werr == nil && why != "" {
		fmt.Fprintf(cl.stderr, "code-foundry: %s\n", why)
		return errReported
	}
	fmt.Fprintf(cl.stderr, "code-foundry: unknown command %q (run `code-foundry commands` to list commands)\n",
		strings.Join(u.words, " "))
	return errUsage
}

// lookupIn resolves args to one of cmds; words that name none are an *unknownCommand.
func (cl *cli) lookupIn(cmds []*v1.Command, args []string) (*v1.Command, []string, error) {
	words := leadingWords(args)
	cmd, n := resolveCommand(cmds, words)
	if cmd != nil && cmd.GetName() != strings.Join(words[:n], ".") && wantsHelp(args[n:]) {
		// `theme --help`: the group's own help, not that of the .show it would run.
		if group := groupCommands(cmds, words[:n]); len(group) > 1 {
			writeGroup(cl.stdout, strings.Join(words[:n], " "), group)
			fmt.Fprintf(cl.stdout, "(`code-foundry %s` alone runs %s)\n", strings.Join(words[:n], " "), cmd.GetName())
			return nil, nil, errHelp
		}
	}
	if cmd == nil {
		if group := groupCommands(cmds, words); len(group) > 0 {
			if wantsHelp(args[len(words):]) {
				// `pr --help`: asked for, so stdout and success, like `pr create --help`.
				writeGroup(cl.stdout, strings.Join(words, " "), group)
				return nil, nil, errHelp
			}
			// `code-foundry thread`: a group, not a command; say what is in it.
			writeGroup(cl.stderr, strings.Join(words, " "), group)
			return nil, nil, errUsage
		}
		return nil, nil, &unknownCommand{words: words}
	}
	return cmd, args[n:], nil
}

// wantsHelp: the args before any `--` ask for help (-h, -help, --help).
func wantsHelp(args []string) bool {
	for _, a := range args {
		switch a {
		case "--":
			return false
		case "-h", "-help", "--help":
			return true
		}
	}
	return false
}

// groupCommands are the commands whose dotted names start with words as segments
// (`thread` lists thread.*, `project worktree` project.worktree.*).
func groupCommands(cmds []*v1.Command, words []string) []*v1.Command {
	if len(words) == 0 {
		return nil
	}
	prefix := strings.Join(words, ".") + "."
	var out []*v1.Command
	for _, c := range cmds {
		if strings.HasPrefix(c.GetName(), prefix) {
			out = append(out, c)
		}
	}
	slices.SortFunc(out, func(a, b *v1.Command) int { return strings.Compare(a.GetName(), b.GetName()) })
	return out
}

// writeGroup lists a group's commands, one per line with its title (E4 4.10: `help
// thread` was "unknown command").
func writeGroup(w io.Writer, group string, cmds []*v1.Command) {
	fmt.Fprintf(w, "%s commands (`code-foundry help <command>` for one):\n", group)
	tw := tabwriter.NewWriter(w, 0, 0, 2, ' ', 0)
	for _, c := range cmds {
		fmt.Fprintf(tw, "  %s\t%s\n", c.GetName(), c.GetTitle())
	}
	_ = tw.Flush()
}

// runRegistry invokes a daemon command.
func (cl *cli) runRegistry(ctx context.Context, args []string) error {
	cmd, rest, err := cl.lookup(ctx, args)
	if errors.Is(err, errHelp) {
		return nil // the group's help, asked for
	}
	if err != nil {
		return err
	}
	fs := cl.newFlagSet(cmd.GetName())
	// The flag package prints a bad flag's error line, then Usage: the help is for -h
	// (errHelp below), a mistake gets one line pointing at it (badFlag).
	fs.Usage = func() {}
	flags := make([]*argFlag, len(cmd.GetArgs()))
	for i, a := range cmd.GetArgs() {
		flags[i] = &argFlag{spec: a}
		fs.Var(flags[i], a.GetName(), a.GetDescription())
	}
	asJSON := fs.Bool("json", false, "print the structured result as JSON")
	yes := new(bool)
	if cmd.GetRequiresConfirmation() {
		fs.BoolVar(yes, "yes", false, "do not ask for confirmation")
	}
	cf := cl.addContextFlags(fs)
	words, err := cl.parseWithPositionals(fs, rest)
	if errors.Is(err, errHelp) {
		// Asked for (-h), so stdout: `thread new -h | less` reads it.
		guide.WriteHelp(cl.stdout, cmd, cl.helpStyle())
		return nil
	}
	if err != nil {
		cl.badFlag(cmd.GetName())
		return err
	}
	if err := cl.assignPositionals(fs, flags, words); err != nil {
		return err
	}
	// These commands authorize the caller itself. Changing a thread's
	// target context must not turn it into Ember or the user.
	if id := cl.threadEnv(); id != "" && cf.thread != id && strings.HasPrefix(cmd.GetName(), "ember.followup.") {
		return errors.New("a thread cannot override --context-thread for private Ember follow-ups")
	}
	if err := cl.refuseEmptyIDs(cmd.GetName(), flags); err != nil {
		return err
	}
	if *asJSON {
		if err := cl.refuseFollowJSON(cmd.GetName(), flags); err != nil {
			return err
		}
	}

	uctx, err := cl.uiContext(cf)
	if err != nil {
		return err
	}
	vals := make(map[string]string, len(flags))
	for _, f := range flags {
		// A worktree arg defaulting to the cwd gives way to an explicit --context-worktree,
		// a project arg (a string: id, name or path) to --context-project.
		if !f.set && f.spec.GetDefaultToCwd() && !(f.spec.GetContextBound() && cf.overrides(f.spec)) {
			wd, err := cl.getwd()
			if err != nil {
				return fmt.Errorf("--%s defaults to the working directory: %w", f.spec.GetName(), err)
			}
			f.value, f.set = wd, true
		}
		if !f.set && f.spec.GetDefaultToThreadEnv() {
			// --flag= (set, empty) opts out.
			if id := cl.threadEnv(); id != "" {
				f.value, f.set = id, true
			}
		}
		if f.set && f.spec.GetFileOrStdin() {
			v, err := cl.readArgSource(f.spec.GetName(), f.value)
			if err != nil {
				return err
			}
			f.value = v
		}
	}
	for _, f := range flags {
		if !f.set {
			continue
		}
		v := f.value
		if f.spec.GetType() == v1.ArgType_ARG_TYPE_PATH {
			if v, err = cl.absPaths(v, f.spec.GetRepeatable()); err != nil {
				return err
			}
		} else if f.spec.GetId() && relativeRef(v) {
			// A project ref may be a path inside the project, which the daemon matches
			// only when absolute: `--project .` from inside a repo. No other id kind takes
			// a path, so for them such a value was never valid either way.
			if v, err = cl.absPath(v); err != nil {
				return err
			}
		}
		vals[f.spec.GetName()] = v
	}

	if present, ok := cliPresenters[cmd.GetName()]; ok {
		c, err := cl.daemon(ctx)
		if err != nil {
			return err
		}
		return present(ctx, cl, c, uctx, vals, *asJSON)
	}
	start := time.Now()
	res, err := cl.invoke(ctx, cmd, uctx, vals, *yes)
	if errors.Is(err, errConnLost) {
		res, err = cl.rewait(ctx, cmd, uctx, vals, start, err)
	}
	if te := (*timeoutError)(nil); errors.As(err, &te) && *asJSON {
		fmt.Fprintln(cl.stdout, timeoutJSON(te))
	}
	if de := (*dataError)(nil); errors.As(err, &de) && *asJSON {
		fmt.Fprintln(cl.stdout, de.line())
	}
	if err != nil {
		return err
	}
	if output, ok := cliOutputs[cmd.GetName()]; ok {
		if err := output(cl, vals, res); err != nil {
			return err
		}
	}
	for _, w := range res.GetWarnings() {
		fmt.Fprintln(cl.stderr, "warning: "+w)
	}
	switch {
	case *asJSON && res.GetResultJson() != "":
		fmt.Fprintln(cl.stdout, res.GetResultJson())
	case *asJSON:
		fmt.Fprintln(cl.stdout, "null")
	case res.GetMessage() != "":
		fmt.Fprintln(cl.stdout, res.GetMessage())
	}
	if code := res.GetExitCode(); code != 0 {
		if code >= 2 {
			// action run --wait exits with the action's code: 2 from make is not a usage
			// mistake, and stderr says so where the two would read the same.
			fmt.Fprintf(cl.stderr, "code-foundry %s: exited with code %d from what it ran, not a usage mistake\n", cmd.GetName(), code)
		}
		return exitCodeError(code)
	}
	if after, ok := cliAfters[cmd.GetName()]; ok {
		c, err := cl.daemon(ctx)
		if err != nil {
			return err
		}
		out := cl.stdout
		if *asJSON {
			out = cl.stderr
		}
		if err := after(ctx, cl, c, uctx, vals, res, out); err != nil {
			return err
		}
	}
	if f, ok := cliFollowers[cmd.GetName()]; ok && !*asJSON && cl.wantsFollow(f, flags) {
		if name, lines, ok := f.target(vals, res); ok {
			c, err := cl.daemon(ctx)
			if err != nil {
				return err
			}
			if f.follow != nil {
				return f.follow(ctx, cl, c, res)
			}
			return cl.followPluginLog(ctx, c, name, lines)
		}
	}
	return nil
}

// refuseEmptyIDs refuses an id or context-bound flag given an empty value (`--id ""`,
// `--id "$CHILD"` with CHILD unset): the daemon takes an empty value as absent and
// falls back to the context, the thread this runs in, so an agent would act on itself.
// A DefaultToThreadEnv flag's empty value is its documented opt-out (--created-by=).
func (cl *cli) refuseEmptyIDs(name string, flags []*argFlag) error {
	for _, f := range flags {
		s := f.spec
		if !f.set || strings.TrimSpace(f.value) != "" || s.GetDefaultToThreadEnv() || (!s.GetId() && !s.GetContextBound()) {
			continue
		}
		hint := "give an id"
		if def := contextDefault(s.GetDescription()); def != "" {
			hint = "leave it out to mean " + def
		}
		fmt.Fprintf(cl.stderr, "code-foundry %s: --%s is empty; %s\n", name, s.GetName(), hint)
		return errUsage
	}
	return nil
}

// contextDefault is what a context-bound arg defaults to, from the "(default: the
// active thread)" its description ends in; "" without one.
func contextDefault(desc string) string {
	i := strings.LastIndex(desc, "(default: ")
	if i < 0 {
		return ""
	}
	def, _, _ := strings.Cut(desc[i+len("(default: "):], ")")
	return def
}

// badFlag follows the flag package's one-line error ("flag provided but not defined:
// -x") with where to look, instead of the whole help: a text that starts with "-" (a
// report's summary) is the usual cause, and "--" before it makes it a word.
func (cl *cli) badFlag(name string) {
	fmt.Fprintf(cl.stderr, "Run `code-foundry help %s` for usage; a value that starts with - goes after --.\n", name)
}

// invokeFailed reports a failed Invoke. A usage mistake (InvalidArgument: a bad or
// missing arg, a context-bound arg with no default) exits 2 with a pointer to help. A
// state the command ran into (FailedPrecondition, NotFound: a thread that is not running,
// a worktree in use, something already done, an id that matches nothing now, a command
// unavailable here) and a command's own failure (CommandFailed: a plugin's error, its
// plugin down) print the message and exit 1: nothing in help would fix them. Anything
// else exits 1 too. An unknown command and a bad flag never get here: lookup and the
// flag parser report them, exit 2.
func (cl *cli) invokeFailed(name string, err error) error {
	var ce *connect.Error
	if !errors.As(err, &ce) {
		return err
	}
	msg := strings.TrimPrefix(ce.Message(), name+": ")
	// A store's sentinel ("invalid argument: ...", "failed precondition: ...") repeats
	// the code in words; the exit status already says it.
	msg = strings.TrimPrefix(msg, strings.ReplaceAll(ce.Code().String(), "_", " ")+": ")
	if code := readFailure(ce); code != "" {
		return cl.dataFailed(name, code, msg)
	}
	if commandFailed(ce) {
		// The command's own failure (a plugin's error, its plugin down): its words, exit 1.
		fmt.Fprintf(cl.stderr, "code-foundry %s: %s\n", name, msg)
		return errReported
	}
	switch ce.Code() {
	case connect.CodeInvalidArgument:
		fmt.Fprintf(cl.stderr, "code-foundry %s: %s\n", name, msg)
		fmt.Fprintf(cl.stderr, "Run `code-foundry help %s` for usage.\n", name)
		return errUsage
	case connect.CodeNotFound, connect.CodeFailedPrecondition:
		fmt.Fprintf(cl.stderr, "code-foundry %s: %s\n", name, msg)
		return errReported
	case connect.CodeDeadlineExceeded:
		// thread.wait's timeout: --json still prints an object (timedOut).
		return &timeoutError{name: name, msg: msg}
	case connect.CodeUnknown:
		// The tool's own words (several lines from gh repo clone or create): as is.
		if strings.Contains(msg, "\n") {
			fmt.Fprintf(cl.stderr, "code-foundry %s failed:\n%s\n", name, msg)
			return errReported
		}
	}
	return fmt.Errorf("%s: %s (%s)", name, msg, ce.Code())
}

// timeoutError is a command that timed out (thread wait --for): exit 1 with its
// message, and with --json an object on stdout so a pipeline into jq gets input.
type timeoutError struct{ name, msg string }

func (e *timeoutError) Error() string { return e.name + ": " + e.msg }

// timeoutJSON is what --json prints for a timeoutError.
func timeoutJSON(e *timeoutError) string {
	b, _ := json.Marshal(struct {
		TimedOut bool   `json:"timedOut"`
		Error    string `json:"error"`
	}{true, e.msg})
	return string(b)
}

// commandFailed reports whether ce carries a CommandFailed detail: the command could not
// do what it was asked on its own terms, not because of how it was called.
func commandFailed(ce *connect.Error) bool {
	for _, d := range ce.Details() {
		if m, err := d.Value(); err == nil {
			if _, ok := m.(*v1.CommandFailed); ok {
				return true
			}
		}
	}
	return false
}

// errReported marks a failure already printed in full (exit 1).
var errReported = errors.New("reported")

// runCommands lists every daemon command with its availability in the given context.
func runCommands(ctx context.Context, cl *cli, args []string) error {
	fs := cl.newFlagSet("commands")
	cf := cl.addContextFlags(fs)
	if err := cl.parseFlags(fs, args); err != nil {
		return quietHelp(err)
	}
	uctx, err := cl.uiContext(cf)
	if err != nil {
		return err
	}
	c, err := cl.daemon(ctx)
	if err != nil {
		return err
	}
	cmds, err := c.ListCommands(ctx, uctx, true)
	if err != nil {
		return err
	}
	w := tabwriter.NewWriter(cl.stdout, 0, 0, 2, ' ', 0)
	fmt.Fprintln(w, "CATEGORY\tNAME\tAVAILABLE\tTITLE")
	for _, cmd := range cmds {
		avail := "no"
		if cmd.GetAvailable() {
			avail = "yes"
		}
		fmt.Fprintf(w, "%s\t%s\t%s\t%s\n", cmd.GetCategory(), cmd.GetName(), avail, cmd.GetTitle())
	}
	return w.Flush()
}

// commandHelp prints help for the daemon command named by words, or the list of a
// group's commands (`help thread`).
func (cl *cli) commandHelp(ctx context.Context, words []string) error {
	c, err := cl.daemon(ctx)
	if err != nil {
		return err
	}
	cmds, err := c.ListCommands(ctx, nil, true)
	if err != nil {
		return err
	}
	// A group (`help thread`, and `help theme`, which alone would run theme.show) lists
	// its commands.
	if cmd, n := resolveCommand(cmds, leadingWords(words)); cmd == nil || (n == len(words) && cmd.GetName() != strings.Join(words, ".")) {
		if group := groupCommands(cmds, words); (len(group) > 1 || cmd == nil && len(group) > 0) && len(leadingWords(words)) == len(words) {
			writeGroup(cl.stdout, strings.Join(words, " "), group)
			return nil
		}
	}
	cmd, rest, err := cl.lookupIn(cmds, words)
	if err != nil {
		return cl.unknown(ctx, c, err)
	}
	if len(rest) > 0 {
		fmt.Fprintf(cl.stderr, "code-foundry help: unexpected arguments %v\n", rest)
		return errUsage
	}
	guide.WriteHelp(cl.stdout, cmd, cl.helpStyle())
	return nil
}
