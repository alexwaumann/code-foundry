package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// config is one sweep target: a branch of a repository, where its results go and who acts
// on them. The launchd agent runs the defaults for main; a test of the red path points the
// same code at a scratch branch and a scratch repository's issues.
type config struct {
	Repo     string // owner/name: the statuses, the fix pull requests, the release
	Branch   string // the branch swept
	Remote   string // the clone's URL
	Issues   string // owner/name of the repository the main-red issue lives in
	Label    string // the issue's label
	Context  string // the commit status's context
	Project  string // the checkout T3 Code knows the project by; agents start there
	Agents   bool   // tell the coordinator
	Release  bool   // a green sweep starts the tip release
	MaxFixes int    // fixes merged without a green sweep before the coordinator stops for the user
	Limit    time.Duration
	Keep     int // sweep logs kept
	Provider string
	Model    string

	State string // state.json and the lock
	Work  string // the clone
	Logs  string // a log per sweep
	Bin   string // the installed executable (install)
	Path  string // PATH for the launchd agent (install)
	Every time.Duration
	// Gap is how long after a green sweep began the next one waits for: main that moves
	// meanwhile is swept once the gap is over, every merge since at once. After a red
	// sweep there is no gap, so a fix is swept as soon as it merges.
	Gap time.Duration
}

func defaults() *config {
	return &config{
		Repo:     "alexwaumann/code-foundry",
		Branch:   "main",
		Label:    "main-red",
		Context:  "local-sweep",
		Agents:   true,
		Release:  true,
		MaxFixes: 2,
		Limit:    90 * time.Minute,
		Keep:     40,
		Every:    2 * time.Minute,
		Gap:      2 * time.Hour,
	}
}

func (c *config) register(fs *flag.FlagSet) {
	fs.StringVar(&c.Repo, "repo", c.Repo, "owner/name of the repository swept")
	fs.StringVar(&c.Branch, "branch", c.Branch, "the branch swept")
	fs.StringVar(&c.Remote, "remote", c.Remote, "the clone's URL (default https://github.com/<repo>.git)")
	fs.StringVar(&c.Issues, "issues", c.Issues, "owner/name for the red issue (default -repo)")
	fs.StringVar(&c.Label, "label", c.Label, "the red issue's label")
	fs.StringVar(&c.Context, "context", c.Context, "the commit status's context")
	fs.StringVar(&c.Project, "project", c.Project, "the checkout the agents' T3 project is (default: this checkout's main worktree)")
	fs.BoolVar(&c.Agents, "agents", c.Agents, "tell the coordinator thread of red sweeps (made when there is none)")
	fs.BoolVar(&c.Release, "release", c.Release, "start the tip release on green")
	fs.IntVar(&c.MaxFixes, "max-fixes", c.MaxFixes, "merged fixes without a green sweep before stopping for the user")
	fs.DurationVar(&c.Limit, "limit", c.Limit, "a sweep running longer, its wait for a check slot aside, is stopped and red")
	fs.IntVar(&c.Keep, "keep", c.Keep, "sweep logs kept")
	fs.StringVar(&c.Provider, "provider", c.Provider, "the agents' T3 provider instance (with -model)")
	fs.StringVar(&c.Model, "model", c.Model, "the agents' model (default: the project's)")
	fs.StringVar(&c.State, "state", c.State, "state folder (default ~/Library/Application Support/code-foundry/sweep/<target>)")
	fs.StringVar(&c.Work, "work", c.Work, "the clone (default ~/Library/Caches/code-foundry/sweep/<target>)")
	fs.StringVar(&c.Logs, "logs", c.Logs, "log folder (default ~/Library/Logs/code-foundry/sweep/<target>)")
	fs.StringVar(&c.Bin, "bin", c.Bin, "install: the executable the agent runs")
	fs.StringVar(&c.Path, "path", c.Path, "install: PATH for the agent (default: this one)")
	fs.DurationVar(&c.Every, "every", c.Every, "install: how often the agent looks at the branch")
	fs.DurationVar(&c.Gap, "gap", c.Gap, "after a green sweep, how long before the next (none after a red one)")
}

// target names this configuration's folders: <repository>-<branch>.
func (c *config) target() string {
	name := c.Repo[strings.LastIndex(c.Repo, "/")+1:]
	return name + "-" + strings.ReplaceAll(c.Branch, "/", "-")
}

func (c *config) resolve() error {
	if strings.Count(c.Repo, "/") != 1 || c.Branch == "" {
		return errors.New("-repo must be owner/name and -branch set")
	}
	if c.Remote == "" {
		c.Remote = "https://github.com/" + c.Repo + ".git"
	}
	if c.Issues == "" {
		c.Issues = c.Repo
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	lib := filepath.Join(home, "Library")
	if c.State == "" {
		c.State = filepath.Join(lib, "Application Support", "code-foundry", "sweep", c.target())
	}
	if c.Work == "" {
		c.Work = filepath.Join(lib, "Caches", "code-foundry", "sweep", c.target())
	}
	if c.Logs == "" {
		c.Logs = filepath.Join(lib, "Logs", "code-foundry", "sweep", c.target())
	}
	if c.Bin == "" {
		c.Bin = filepath.Join(lib, "Application Support", "code-foundry", "sweep", "bin", "code-foundry-sweep")
	}
	if c.Path == "" {
		c.Path = os.Getenv("PATH")
	}
	if c.Project == "" {
		c.Project = mainWorktree()
	}
	if c.MaxFixes < 1 || c.Keep < 1 || c.Limit <= 0 || c.Gap < 0 {
		return fmt.Errorf("-max-fixes and -keep must be at least 1, -limit positive, -gap not negative")
	}
	return nil
}

// mainWorktree is the main worktree of the checkout the command runs in, the folder T3
// Code knows the project by; none outside a checkout.
func mainWorktree() string {
	out, err := exec.Command("git", "rev-parse", "--path-format=absolute", "--git-common-dir").Output()
	if err != nil {
		return ""
	}
	dir := strings.TrimSpace(string(out))
	if filepath.Base(dir) != ".git" {
		return ""
	}
	return filepath.Dir(dir)
}

// newFlagSet is a flag set for c that reports nothing: for reading flags back in tests.
func newFlagSet(c *config) *flag.FlagSet {
	fs := flag.NewFlagSet("sweep", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	c.register(fs)
	return fs
}
