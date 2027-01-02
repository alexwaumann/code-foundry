package main

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"path/filepath"
	"regexp"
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
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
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
// the project (project.publish).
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

// listContext is who lists the commands before a command's own flags are read: this CLI, in the
// thread it runs in. The list then has what is the user's alone, or Ember's, when they may run it.
func (cl *cli) listContext() *v1.UiContext {
	return &v1.UiContext{Origin: v1.CallOrigin_CALL_ORIGIN_CLI, ActiveThreadId: cl.threadEnv()}
}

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

// pathRefs are the args, by command, that name a folder or something else: a relative folder
// is made absolute as a path's is (plugin install ., where a name is a registry's plugin).
var pathRefs = map[string]string{"plugin.install": "ref"}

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
// dots. It returns the command and how many words it consumed.
func resolveCommand(cmds []*v1.Command, words []string) (*v1.Command, int) {
	for n := len(words); n > 0; n-- {
		name := strings.Join(words[:n], ".")
		for _, c := range cmds {
			if c.GetName() == name {
				return c, n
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
	cmds, err := c.ListCommands(ctx, cl.listContext(), true)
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
// exit 1), else the name is a mistake (exit 2), such as one from before 1.0.0, which has
// another one now.
func (cl *cli) unknown(ctx context.Context, c *client.Client, err error) error {
	var u *unknownCommand
	if !errors.As(err, &u) {
		return err
	}
	// The words after a command's name are its arguments, so the longest name that is known
	// says why.
	for n := len(u.words); n > 0; n-- {
		if why := command.WhyGone(strings.Join(u.words[:n], ".")); why != "" {
			return cl.failedAt(pageapi.Invalid, why)
		}
		if why, code := cl.whyAbsent(ctx, c, strings.Join(u.words[:n], ".")); why != "" {
			return cl.failedAt(code, why)
		}
	}
	return cl.failedAt(pageapi.Invalid, u.Error()+" (run `code-foundry commands` to list commands)")
}

// whyAbsent is why the caller has no command called name, as the read command.list by name says
// it, and the code of the refusal: what a plugin that does not run needs (unavailable), or who
// alone may call one that is internal (not-applicable). It is "" when the daemon knows nothing
// more than that there is none, as an older daemon that does not say why answers (invalid), so
// that the name is then an unknown one.
func (cl *cli) whyAbsent(ctx context.Context, c *client.Client, name string) (string, pageapi.ErrorCode) {
	res, err := c.Command.Invoke(ctx, connect.NewRequest(&v1.InvokeCommandRequest{
		Name: "command.list", Context: cl.listContext(), Args: map[string]string{"command": name},
	}))
	if ce := (*connect.Error)(nil); errors.As(err, &ce) && errorCode(ce) == pageapi.Unavailable {
		return ce.Message(), pageapi.Unavailable
	}
	if err != nil {
		return "", ""
	}
	var list pageapi.Commands
	if json.Unmarshal([]byte(res.Msg.GetResultJson()), &list) != nil || len(list.Items) != 1 {
		return "", ""
	}
	return command.Refusal(list.Items[0].Internal, name), pageapi.NotApplicable
}

// lookupIn resolves args to one of cmds; words that name none are an *unknownCommand.
func (cl *cli) lookupIn(cmds []*v1.Command, args []string) (*v1.Command, []string, error) {
	words := leadingWords(args)
	cmd, n := resolveCommand(cmds, words)
	if cmd == nil {
		if group := groupCommands(cmds, words); len(group) > 0 {
			if wantsHelp(args[len(words):]) {
				// `pr --help`: asked for, so stdout and success, like `pr create --help`.
				writeGroup(cl.stdout, strings.Join(words, " "), group)
				return nil, nil, errHelp
			}
			// `code-foundry thread`: a group, not a command; say what is in it.
			writeGroup(cl.stderr, strings.Join(words, " "), group)
			return nil, nil, saidUsage(strconv.Quote(strings.Join(words, " ")) + " is a group of commands: name one of them")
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
// (`thread` lists thread.*, `git branch` git.branch.*).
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
	typed := cl.asJSON
	fs.BoolVar(&cl.asJSON, "json", false, "print the structured result as JSON")
	yes := new(bool)
	if cmd.GetRequiresConfirmation() {
		fs.BoolVar(yes, "yes", false, "do not ask for confirmation")
	}
	ask := new(bool)
	if cmd.GetDialog() {
		fs.BoolVar(ask, "ask", false, "open its dialog in the app, with what you give filled in, and wait for the user there")
	}
	pick := new(bool)
	if cmd.GetPick() {
		fs.BoolVar(pick, "pick", false, "have the user pick one in the app, and print what they picked; nothing opens")
	}
	cf := cl.addContextFlags(fs)
	words, err := cl.parseWithPositionals(fs, rest)
	if errors.Is(err, errHelp) {
		// Asked for (-h), so stdout: `thread new -h | less` reads it.
		guide.WriteHelp(cl.stdout, cmd, cl.helpStyle())
		return nil
	}
	if err != nil {
		cl.asJSON = typed
		cl.badFlag(cmd.GetName(), err)
		return err
	}
	if name, ok := programExits[cmd.GetName()]; ok && name != "" {
		cl.passesExit = flagOn(fs, name)
	}
	if err := cl.assignPositionals(fs, flags, words); err != nil {
		return err
	}
	if err := cl.refuseEmptyIDs(cmd.GetName(), flags); err != nil {
		return err
	}
	if cl.asJSON {
		if err := cl.refuseFollowJSON(cmd.GetName(), flags); err != nil {
			return err
		}
	}

	uctx, err := cl.uiContext(cf)
	if err != nil {
		return err
	}
	// What was typed, before the defaults below fill anything in.
	given := make(map[string]bool, len(flags))
	for _, f := range flags {
		given[f.spec.GetName()] = f.set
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
		// The thread's own id, unless --flag= (set, empty) opts out or an arg that narrows the
		// call by itself was typed (ThreadEnvUnless: worktree list --project X lists X's).
		if !f.set && f.spec.GetDefaultToThreadEnv() && !slices.ContainsFunc(f.spec.GetThreadEnvUnless(), func(n string) bool { return given[n] }) {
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
		} else if (f.spec.GetId() || pathRefs[cmd.GetName()] == f.spec.GetName()) && relativeRef(v) {
			// A project ref may be a path inside the project, which the daemon matches
			// only when absolute: `--project .` from inside a repo. No other id kind takes
			// a path, so for them such a value was never valid either way.
			if v, err = cl.absPath(v); err != nil {
				return err
			}
		}
		vals[f.spec.GetName()] = v
	}

	// With ask or pick the daemon opens the dialog or the picker, and the user answers there: what
	// the CLI shows its own way below does the work here, which such a call must not start.
	in := opens{ask: *ask, pick: *pick}
	forUser := in.ask || in.pick
	if !forUser && cmd.GetWatch() && vals["watch"] == "true" {
		c, err := cl.daemon(ctx)
		if err != nil {
			return err
		}
		return presentCommandWatch(ctx, cl, c, cmd.GetName(), uctx, vals, cl.asJSON)
	}
	if present, ok := cliPresenters[cmd.GetName()]; ok && !forUser && presents(cmd.GetName(), vals) {
		c, err := cl.daemon(ctx)
		if err != nil {
			return err
		}
		return present(ctx, cl, c, uctx, vals, cl.asJSON)
	}
	start := time.Now()
	res, err := cl.invoke(ctx, cmd, uctx, vals, *yes, in)
	if errors.Is(err, errConnLost) {
		res, err = cl.rewait(ctx, cmd, uctx, vals, start, err)
	}
	if err != nil {
		return err
	}
	if output, ok := cliOutputs[cmd.GetName()]; ok {
		if err := output(cl, vals, res); err != nil {
			return withResult(err, res)
		}
	}
	for _, w := range res.GetWarnings() {
		fmt.Fprintln(cl.stderr, "warning: "+w)
	}
	// Beside the warnings, so that stdout stays the result, with --json too: a thread reads it there.
	if line := undoLine(res.GetUndoJson()); line != "" {
		fmt.Fprintln(cl.stderr, line)
	}
	if msg := res.GetMessage(); msg != "" && !cl.asJSON {
		fmt.Fprintln(cl.stdout, msg)
	}
	if err := cl.endedWith(cmd.GetName(), res); err != nil {
		return err
	}
	if after, ok := cliAfters[cmd.GetName()]; ok {
		c, err := cl.daemon(ctx)
		if err != nil {
			return err
		}
		out := cl.stdout
		if cl.asJSON {
			out = cl.stderr
		}
		if err := after(ctx, cl, c, uctx, vals, res, out); err != nil {
			return withResult(err, res)
		}
	}
	if cl.asJSON {
		// Last, so that a call that fails above prints that alone.
		fmt.Fprintln(cl.stdout, cmp.Or(res.GetResultJson(), "null"))
		return nil
	}
	if f, ok := cliFollowers[cmd.GetName()]; ok && cl.wantsFollow(f, flags) {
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
		return cl.failedWith(name, pageapi.Invalid, fmt.Sprintf("--%s is empty; %s", s.GetName(), hint))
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
// report's summary) is the usual cause, and "--" before it makes it a word. A flag that has
// another name since 1.0.0 is answered with that.
func (cl *cli) badFlag(name string, err error) {
	if m := undefinedFlag.FindStringSubmatch(err.Error()); m != nil {
		if why := command.WhyGone(name + " --" + m[1]); why != "" {
			fmt.Fprintln(cl.stderr, why)
			return
		}
	}
	fmt.Fprintf(cl.stderr, "Run `code-foundry help %s` for usage; a value that starts with - goes after --.\n", name)
}

// undefinedFlag is the flag package's error for a flag that a command does not have.
var undefinedFlag = regexp.MustCompile(`flag provided but not defined: --?(\S+)`)

// invokeFailed reports a failed Invoke. A usage mistake (InvalidArgument: a bad or
// missing arg, a context-bound arg with no default) exits 2 with a pointer to help. A
// state the command ran into (FailedPrecondition, NotFound: a thread that is not running,
// a worktree in use, something already done, an id that matches nothing now, a command
// unavailable here) and a command's own failure (CommandFailed: a plugin's error, its
// plugin down) print the message and exit 1: nothing in help would fix them. A timeout
// exits 124, anything else 1. An unknown command and a bad flag never get here: lookup and
// the flag parser report them, exit 2.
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
		return cl.readFailed(name, pageapi.ErrorCode(code), msg)
	}
	code := errorCode(ce)
	if ce.Code() == connect.CodeUnknown && strings.Contains(msg, "\n") {
		// The tool's own words (several lines from gh repo clone or create): as is.
		fmt.Fprintf(cl.stderr, "code-foundry %s failed:\n%s\n", name, msg)
		return &failure{code: code, msg: msg, said: true}
	}
	f := cl.failedWith(name, code, msg)
	switch {
	case code != pageapi.Invalid:
	case commandFailed(ce):
		// A plugin refused what it was given: help does not know why.
		f.exit = exitFailed
	default:
		fmt.Fprintf(cl.stderr, "Run `code-foundry help %s` for usage.\n", name)
	}
	return f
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
	cmds, err := c.ListCommands(ctx, cl.listContext(), true)
	if err != nil {
		return err
	}
	// A group (`help thread`) lists its commands.
	if cmd, _ := resolveCommand(cmds, leadingWords(words)); cmd == nil {
		if group := groupCommands(cmds, words); len(group) > 0 && len(leadingWords(words)) == len(words) {
			writeGroup(cl.stdout, strings.Join(words, " "), group)
			return nil
		}
	}
	cmd, rest, err := cl.lookupIn(cmds, words)
	if err != nil {
		return cl.unknown(ctx, c, err)
	}
	if len(rest) > 0 {
		return cl.failedWith("help", pageapi.Invalid, fmt.Sprintf("unexpected arguments %v", rest))
	}
	guide.WriteHelp(cl.stdout, cmd, cl.helpStyle())
	return nil
}

// undoLine is the line that says how to take a change back, from its answer's undo_json; "" for
// none.
func undoLine(js string) string {
	if js == "" {
		return ""
	}
	var u pageapi.Undo
	if err := json.Unmarshal([]byte(js), &u); err != nil || u.UndoID == "" {
		return ""
	}
	return command.UndoLine(&u, time.Now())
}
