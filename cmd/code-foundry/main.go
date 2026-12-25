// Command code-foundry is the single binary for the daemon, the CLI verbs, and the GUI
// launcher.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/signal"
	"strings"
	"syscall"

	"github.com/alexwaumann/code-foundry/internal/client"
	"github.com/alexwaumann/code-foundry/internal/paths"
)

// subcommand is a local infrastructure verb. Every user action is a daemon command
// (internal/command) and reaches the CLI through runRegistry, never through this table.
type subcommand struct {
	name    string
	summary string
	run     func(ctx context.Context, cl *cli, args []string) error
}

var subcommands = []subcommand{
	{"daemon", "Run the daemon in the foreground (--dev for text logs on stderr and the browser dev frontend)", runDaemon},
	{"status", "Show daemon status, starting it if needed", runStatus},
	{"version", "Print version information", runVersion},
	{"commands", "List daemon commands and their availability (--context-* flags)", runCommands},
	{"events", "Stream the daemon's events, one line each (--source, --since seq, --since-epoch, --json); for agents and scripts. --json is diagnostic output: its shape may change in any release", runEvents},
	{"guide", "Print a Markdown guide for an agent driving threads from the CLI (made from the command registry); guide <topic> for one category of commands", runGuide},
	{"gui", "Start the app (the GUI installed next to this CLI, or the dev build)", runGUI},
	{"update", "Download the latest release for `app restart`, or install it when no daemon runs (also --update; --version, --force, --yes)", runUpdate},
}

// cli carries the dispatcher's I/O and daemon connection so tests can swap them.
type cli struct {
	stdout, stderr io.Writer
	// connect returns a client for the daemon, starting it if needed. Use daemon, which
	// connects once per run.
	connect func(context.Context) (*client.Client, error)
	// conn is the client daemon returns, kept for the rest of the run.
	conn *client.Client
	// getwd resolves relative path flags.
	getwd func() (string, error)
	// stdin and interactive serve confirmation prompts; without them (or when
	// interactive reports false) destructive commands need --yes.
	stdin       io.Reader
	interactive func() bool
	// getenv reads the environment (os.Getenv); nil reads nothing. It supplies the
	// default --context-thread (paths.EnvThread, set in a thread's Claude session).
	getenv func(string) string
	// local is what daemon.start and daemon.stop do without a daemon; nil: this home's.
	local localDaemon
	// asJSON and passesExit are the call's --json and whether it ends with the exit code of a
	// program (programExits): as typed, until its flags are read.
	asJSON, passesExit bool
}

func main() {
	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelWarn})))
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	cl := &cli{stdout: os.Stdout, stderr: os.Stderr, connect: connectDaemon, getwd: os.Getwd, stdin: os.Stdin, interactive: stdinIsTerminal,
		getenv: os.Getenv}
	code := cl.run(ctx, os.Args[1:])
	stop()
	os.Exit(code)
}

// run is one call of the CLI, to its exit code.
func (cl *cli) run(ctx context.Context, args []string) int { return cl.finish(cl.dispatch(ctx, args)) }

// daemon returns the run's daemon client: connect's on first use (which starts the
// daemon if needed and pings it), the same one after.
func (cl *cli) daemon(ctx context.Context) (*client.Client, error) {
	if cl.conn != nil {
		return cl.conn, nil
	}
	c, err := cl.connect(ctx)
	if err != nil {
		return nil, unreachable(err)
	}
	cl.conn = c
	return c, nil
}

func connectDaemon(ctx context.Context) (*client.Client, error) {
	p, err := paths.Resolve()
	if err != nil {
		return nil, err
	}
	opts, err := connectOptions(os.Getenv)
	if err != nil {
		return nil, err
	}
	return client.Connect(ctx, p, opts)
}

// connectOptions prefers the loopback endpoint a thread's environment names
// (client.EnvEndpoint, client.EnvToken) over the Unix socket. Sandboxed threads
// cannot reach Unix sockets, and Connect never auto-starts a daemon for an endpoint. A
// thread's action run has the token alone, which says over the socket which thread asks.
func connectOptions(getenv func(string) string) (client.ConnectOptions, error) {
	ep, ok, err := client.EndpointFromEnv(getenv)
	if err != nil {
		return client.ConnectOptions{}, err
	}
	if !ok {
		return client.ConnectOptions{Token: strings.TrimSpace(getenv(client.EnvToken))}, nil
	}
	return client.ConnectOptions{Endpoint: &ep}, nil
}

// dispatch runs a local verb, or else a daemon command. A local verb followed by a bare
// word ("daemon stop") is a daemon command name, not the verb with an argument.
func (cl *cli) dispatch(ctx context.Context, args []string) error {
	if len(args) == 0 {
		fmt.Fprintln(cl.stdout, "code-foundry: open the app with `code-foundry gui`.")
		fmt.Fprintln(cl.stdout, "Run `code-foundry help` for available commands.")
		return nil
	}
	cl.asJSON, cl.passesExit = asks(args, "json"), passes(args)
	if run, rest, ok := daemonLocal(args); ok {
		return run(ctx, cl, rest)
	}
	name, rest := args[0], args[1:]
	switch name {
	case "help", "-h", "-help", "--help":
		return cl.help(ctx, rest)
	case "--update":
		return runUpdate(ctx, cl, rest)
	case "--version", "-version", "-v":
		return runVersion(ctx, cl, rest)
	}
	if sc, ok := localVerb(name); ok && (len(rest) == 0 || !isWord(rest[0]) || verbTakesWords[name]) {
		return sc.run(ctx, cl, rest)
	}
	if !isWord(name) {
		msg := fmt.Sprintf("unknown flag %q", name)
		fmt.Fprintf(cl.stderr, "code-foundry: %s\n\n", msg)
		cl.usage(cl.stderr)
		return saidUsage(msg)
	}
	return cl.runRegistry(ctx, args)
}

// verbTakesWords are the local verbs that take a positional word ("guide action", a
// topic). Any other local verb followed by a word goes to the registry ("app status" is
// app.status), but daemon.start and daemon.stop (daemonLocal).
var verbTakesWords = map[string]bool{"guide": true}

func localVerb(name string) (subcommand, bool) {
	for _, c := range subcommands {
		if c.name == name {
			return c, true
		}
	}
	return subcommand{}, false
}

// isWord reports whether s is a positional token rather than a flag.
func isWord(s string) bool { return s != "" && !strings.HasPrefix(s, "-") }

// help prints general usage, a local verb's summary, or a daemon command's help.
func (cl *cli) help(ctx context.Context, args []string) error {
	if len(args) == 0 {
		cl.usage(cl.stdout)
		return nil
	}
	if sc, ok := localVerb(args[0]); ok && len(args) == 1 {
		fmt.Fprintf(cl.stdout, "code-foundry %s: %s\n", sc.name, sc.summary)
		return nil
	}
	return cl.commandHelp(ctx, args)
}

func (cl *cli) usage(w io.Writer) {
	fmt.Fprintln(w, "Usage: code-foundry <command> [flags]")
	fmt.Fprintln(w)
	fmt.Fprintln(w, "Built-in commands:")
	for _, c := range subcommands {
		fmt.Fprintf(w, "  %-10s %s\n", c.name, c.summary)
	}
	fmt.Fprintf(w, "  %-10s %s\n", "help", "Show this help, or `help <command>` for one command")
	fmt.Fprintln(w)
	fmt.Fprintln(w, "Daemon commands come from the daemon's command registry. Run `code-foundry commands`")
	fmt.Fprintln(w, "to list them. Invoke one by its dotted name or with spaces:")
	fmt.Fprintln(w, "  code-foundry terminal.new --cwd .")
	fmt.Fprintln(w, "  code-foundry terminal new --cwd .")
	fmt.Fprintln(w, "  code-foundry settings set appearance.font_size 14")
	fmt.Fprintln(w)
	fmt.Fprintln(w, "Exit codes:")
	fmt.Fprintln(w, "  0    done")
	fmt.Fprintln(w, "  1    failed, not found or refused")
	fmt.Fprintln(w, "  2    bad usage: the same call fails again")
	fmt.Fprintln(w, "  3    the command asks for confirmation and nothing was done (--yes)")
	fmt.Fprintln(w, "  124  timed out")
	fmt.Fprintln(w, "  125  `action run --wait` and `action output --watch` failed themselves: any other code is the action's")
	fmt.Fprintln(w, "A failed call with --json prints {\"error\", \"code\", \"data\"?} on stdout: code says why, data is")
	fmt.Fprintln(w, "what was done or found all the same.")
}

// newFlagSet returns a FlagSet that prints parse errors to stderr.
func (cl *cli) newFlagSet(name string) *flag.FlagSet {
	fs := flag.NewFlagSet("code-foundry "+name, flag.ContinueOnError)
	fs.SetOutput(cl.stderr)
	return fs
}

// parseFlags parses args into fs. It returns errHelp for -h, a usage failure on bad
// flags or stray positional arguments.
func (cl *cli) parseFlags(fs *flag.FlagSet, args []string) error {
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return errHelp
		}
		return saidUsage(err.Error())
	}
	if fs.NArg() > 0 {
		return cl.strayArgs(fs, fs.Args(), "")
	}
	return nil
}

// strayArgs refuses words that no argument takes; hint is where they were probably meant to go.
func (cl *cli) strayArgs(fs *flag.FlagSet, words []string, hint string) error {
	msg := fmt.Sprintf("unexpected arguments %v%s", words, hint)
	fmt.Fprintf(cl.stderr, "%s: %s\n", fs.Name(), msg)
	return saidUsage(msg)
}

// errHelp means -h was given and usage was printed; callers return nil.
var errHelp = errors.New("help requested")
