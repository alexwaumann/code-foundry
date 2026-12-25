package command

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"regexp"
	"strings"
	"unicode"

	"github.com/alexwaumann/code-foundry/internal/store/request"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Every public read is a command of its own name on the command line (docs/PLUGIN-ACTIONS.md):
// the command line, a thread and a script read what a page reads under the same name, with the
// same arguments and the same --json. Most reads have a command written for them, with a text
// of its own. RegisterReads makes one from the read itself for each of the others: its
// arguments are the flags, its doc is the description, its result is --json, and the text is
// readTexts' or the JSON. What the read keeps from a caller it keeps from the command too: the
// command reads it as its caller, a thread as that thread (readAs).

// windowReads are the reads that only the app's window has a use for (docs/PLUGIN-ACTIONS.md,
// Internal: the window's reads): a page reads them, and their commands are the window's alone
// (ForWindow), so that the window reads them by name as it reads every other.
var windowReads = map[string]bool{
	"backdrop.list": true, "backdrop.read": true,
	"ember.task.version": true, "ember.task.version.file": true,
	"file.directories": true, "file.ignored": true, "file.infer": true, "file.viewable": true,
	"project.inspect": true, "project.publish-owners": true,
	"repo.get": true, "repo.search": true,
	"thread.commands.builtin": true, "thread.placement": true, "thread.request": true,
	"worktree.cleanable": true,
}

// readNames are the titles and categories of the commands that RegisterReads makes, which a
// read has none of. A category is where a person looks for the command: the files of a checkout
// are the worktree's, its changes git's.
var readNames = map[string]struct{ title, category string }{
	"diff.file":       {"Read a Side of a Changed File", "Git"},
	"diff.get":        {"List Changed Files", "Git"},
	"file.match":      {"Find Files by Name", "Worktree"},
	"file.read":       {"Read File", "Worktree"},
	"file.search":     {"Search Files for Text", "Worktree"},
	"file.stat":       {"Show What Is at a Path", "Worktree"},
	"git.branch.list": {"List Branches", "Git"},
	"git.log":         {"List Commits", "Git"},
	"pr.image":        {"Read Pull Request Image", "Pull Request"},
	"pr.reviewers":    {"List Possible Reviewers", "Pull Request"},
	"terminal.text":   {"Read Terminal", "Terminal"},

	// The window's own (windowReads).
	"backdrop.list":           {"List Backdrops", "Settings"},
	"backdrop.read":           {"Read Backdrop", "Settings"},
	"ember.task.version":      {"Show Task Version", "Ember"},
	"ember.task.version.file": {"Read Task Version File", "Ember"},
	"file.directories":        {"List Folders", "Worktree"},
	"file.ignored":            {"Suggest Ignored Files", "Worktree"},
	"file.infer":              {"Find Files Named in Text", "Worktree"},
	"file.viewable":           {"Check Files Named in Text", "Worktree"},
	"project.inspect":         {"Inspect Folder", "Project"},
	"project.publish-owners":  {"List Publish Owners", "Project"},
	"repo.get":                {"Look Up Repository", "Project"},
	"repo.search":             {"Search Repositories", "Project"},
	"thread.commands.builtin": {"List Built-in Slash Commands", "Thread"},
	"thread.placement":        {"Check Thread Placement", "Thread"},
	"thread.request":          {"Read Thread Request", "Thread"},
	"worktree.cleanable":      {"List Worktrees to Clean Up", "Project"},
}

// readAsks are the questions of the reads that ask the user first (docs/PLUGIN-ACTIONS.md, What
// asks first).
var readAsks = map[string]func(r *Registry) func(context.Context, Context, Args) (*request.Ask, error){
	pageapi.TerminalText.Name: func(r *Registry) func(context.Context, Context, Args) (*request.Ask, error) {
		return r.terminalTextAsk
	},
}

// RegisterReads registers a command for each public read that has none (see above). It runs
// after every other Register, so that a read with a command of its own keeps that one.
func RegisterReads(r *Registry) error {
	var errs []error
	for _, op := range pageapi.Resources() {
		r.mu.RLock()
		_, has := r.cmds[op.Name]
		r.mu.RUnlock()
		if has {
			continue
		}
		c, err := r.readCommand(op)
		if err == nil {
			err = r.Register(c)
		}
		errs = append(errs, err)
	}
	return errors.Join(errs...)
}

// readCommand is the command of the read op.
func (r *Registry) readCommand(op pageapi.Operation) (Command, error) {
	names, ok := readNames[op.Name]
	if !ok {
		return Command{}, fmt.Errorf("the read %s has no command: give it a title and a category in readNames, and put it in windowReads too if only the window reads it", op.Name)
	}
	var args []ArgSpec
	for _, f := range op.CallerArgs() {
		a, err := readFlag(op.Name, f)
		if err != nil {
			return Command{}, fmt.Errorf("%s: %w", op.Name, err)
		}
		args = append(args, a)
	}
	result, text := op.Result(), readTexts[op.Name]
	c := Command{
		Name: op.Name, Title: names.title, Category: names.category, Description: op.Doc,
		ReadOnly: true, NoPalette: true, NoKeybinding: true, JSON: result, Args: args,
		NoIndex: windowReads[op.Name],
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			raw, err := readOnce[json.RawMessage](ctx, r, uctx, op.Name, a, nil)
			if err != nil {
				return Result{}, err
			}
			v := reflect.New(result)
			if err := json.Unmarshal(raw, v.Interface()); err != nil {
				return Result{}, fmt.Errorf("%s: %w", op.Name, err)
			}
			msg := ""
			if text != nil {
				msg = text(v.Elem().Interface())
			} else {
				var b bytes.Buffer
				if err := json.Indent(&b, raw, "", "  "); err == nil {
					msg = b.String()
				}
			}
			return Result{Message: msg, JSON: v.Elem().Interface()}, nil
		},
	}
	if windowReads[op.Name] {
		c.Internal = ForWindow
	}
	if ask, ok := readAsks[op.Name]; ok {
		c.Asks = ask(r)
	}
	if more, ok := readMore[op.Name]; ok {
		c = more(r, c)
	}
	return c, nil
}

// readDefault is a number's default in the doc of a read's argument: it is declared nowhere
// else (cmd/contractlint holds a command's flag to it).
var readDefault = regexp.MustCompile(`(\d+) if left out`)

// readFlag is the flag of a read's argument f: its name in kebab case, its type, and its doc.
func readFlag(read string, f pageapi.Field) (ArgSpec, error) {
	a := ArgSpec{Name: kebab(f.Name), Required: !f.Optional, Description: f.Doc}
	t := f.Type
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	switch {
	case t == reflect.TypeFor[pageapi.Thread]():
		a.Type, a.ID, a.DefaultToThreadEnv, a.Description = String, ThreadID, true, "The thread's id. Yours if left out."
	case pageapi.Values(t) != nil:
		a.Type, a.Enum = Enum, pageapi.Values(t)
	case t.Kind() == reflect.Bool:
		a.Type = Bool
	case t.Kind() == reflect.Int || t.Kind() == reflect.Int32 || t.Kind() == reflect.Int64:
		a.Type = Int
		if m := readDefault.FindStringSubmatch(f.Doc); m != nil {
			a.Default = m[1]
		}
	case t.Kind() == reflect.Slice && t.Elem().Kind() == reflect.String && pageapi.Values(t.Elem()) == nil:
		a.Type, a.Repeatable = String, true
	case t.Kind() == reflect.String:
		a.Type = String
	case t.Kind() == reflect.Struct || t.Kind() == reflect.Map || t.Kind() == reflect.Slice:
		a.Type = Object
	default:
		return ArgSpec{}, fmt.Errorf("argument %s: a %s has no flag", f.Name, t)
	}
	switch {
	case a.Type != String:
	case readPaths[a.Name]:
		a.Type = Path
	case a.Name == "base" && readBases[read]:
		a.Type, a.DefaultToCwd = Path, true
	case !a.Repeatable:
		a.ID = cmp.Or(a.ID, readIDs[a.Name])
	}
	if !a.Repeatable && (a.Type == String || a.Type == Path) {
		// A word on the command line, in the order the read declares them, for what it needs.
		a.Positional = a.Required
	}
	return a, nil
}

// readIDs are the kinds of id that an argument of a read takes, by its name: the command line
// then resolves a unique suffix, or a project's name, as it does for every command.
var readIDs = map[string]IDKind{"project": ProjectID, "terminal": TerminalID, "thread": ThreadID}

// readPaths are the arguments that are places on the disk, which the command line takes as it
// does every path: relative to the folder it runs in. readBases are the reads whose base is that
// folder when left out, so that their relative path is too. diff.get's and diff.file's paths are
// the checkout's own, relative to it, and stay as they are given.
var (
	readPaths = map[string]bool{"worktree": true, "checkouts": true}
	readBases = map[string]bool{pageapi.FileRead.Name: true, pageapi.FileStat.Name: true}
)

// kebab is the flag of a read's argument: filesOnly is files-only.
func kebab(name string) string {
	var b strings.Builder
	for i, c := range name {
		if unicode.IsUpper(c) && i > 0 {
			b.WriteByte('-')
		}
		b.WriteRune(unicode.ToLower(c))
	}
	return b.String()
}
