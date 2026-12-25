package command

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"reflect"
	"regexp"
	"slices"
	"strings"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/pluginscaffold"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// plugin.new: start a plugin repository from a template, with the module made and the SDK
// fetched at this daemon's pin; or as an editable copy of a bundled plugin, linked as a disabled
// dev plugin.

// PluginScaffolder makes a plugin repository (pluginscaffold.Scaffolder).
type PluginScaffolder interface {
	New(ctx context.Context, name, parent, owner, starter string) (pluginscaffold.Result, error)
}

var errNoScaffolder = connect.NewError(connect.CodeUnimplemented, errors.New("plugin new is not available"))

// pluginTemplates are the templates plugin.new --from takes; any other name is a bundled plugin
// to copy.
var pluginTemplates = []string{"minimal", "checklist", "pulse"}

// PluginNew is plugin.new's JSON: what it made, and with --from a bundled plugin the copy.
type PluginNew struct {
	pluginscaffold.Result
	Plugin *pageapi.PluginDetails `json:"plugin,omitempty" doc:"The copy of a bundled plugin, as plugin.list has it: a disabled dev plugin. Left out for a template."`
}

// RegisterPluginNew registers plugin.new. A nil s makes a template fail with Unimplemented, a
// nil copier a copy.
func RegisterPluginNew(r *Registry, s PluginScaffolder, copier PluginCopyBackend) error {
	return r.Register(Command{
		Name:      "plugin.new",
		JSON:      reflect.TypeFor[PluginNew](),
		NoPalette: true,
		Title:     "New Plugin",
		Description: "Start a plugin repository: <dir>/" + pluginscaffold.DirPrefix + "<name> from a template " +
			"with its name filled in, then go mod init, go get the SDK at this daemon's pin and go mod tidy (up to 5 minutes). " +
			"If go fails, the files stay and it prints the commands to finish by hand (exit 1). The frontend templates (checklist, pulse) skip Go. " +
			"It runs neither git init nor plugin install. --from a bundled plugin instead copies it, with its own preferences and data, " +
			"and links the copy as a disabled dev plugin.",
		Category:     "Plugin",
		NoKeybinding: true,
		Args: []ArgSpec{
			{Name: "name", Type: String, Required: true, Positional: true, Description: "The plugin's name: lowercase letters, digits and single hyphens, a letter first"},
			{Name: "dir", Type: Path, Positional: true, Description: "The folder to make the repository in, inside your home directory (default: your home directory)"},
			{Name: "from", Type: String, Description: "minimal (default: a Go plugin), checklist (standalone HTML with no host data), pulse " +
				"(React board and linked thread), or the name of a bundled plugin to copy"},
			{Name: "owner", Type: String, Description: "GitHub owner for the module path github.com/<owner>/" + pluginscaffold.DirPrefix + "<name> (default: a bare module path)"},
		},
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			from := a.String("from")
			if from != "" && !slices.Contains(pluginTemplates, from) {
				return copyPlugin(ctx, r, copier, a)
			}
			if s == nil {
				return Result{}, errNoScaffolder
			}
			res, err := s.New(ctx, a.String("name"), a.Path("dir"), a.String("owner"), from)
			if errors.Is(err, pluginscaffold.ErrInvalid) {
				return Result{}, connect.NewError(connect.CodeInvalidArgument, err)
			}
			if err != nil {
				return Result{}, err
			}
			if res.Module == "" {
				msg := fmt.Sprintf("created %s (%d files)\ncd %s && %s", res.Dir, len(res.Files), quoteArg(res.Dir), pluginNext)
				return Result{Message: msg, JSON: PluginNew{Result: res}}, nil
			}
			msg, code := formatPluginNew(res, a.String("owner"), a.String("name"))
			return Result{Message: msg, JSON: PluginNew{Result: res}, ExitCode: code}, nil
		},
	})
}

// pluginNext is the command that runs a new plugin's folder.
const pluginNext = `code-foundry plugin install "$PWD" --watch --follow=false`

// copyPlugin is plugin.new --from a bundled plugin.
func copyPlugin(ctx context.Context, r *Registry, copier PluginCopyBackend, a Args) (Result, error) {
	if a.Has("owner") {
		return Result{}, InvalidArg("owner", "a copy keeps the module of the plugin it copies: --owner goes with a template")
	}
	if copier == nil {
		return Result{}, Failed(errors.New("copying plugins is unavailable"))
	}
	name, err := copier.CopyBundled(ctx, a.String("from"), a.String("name"), a.Path("dir"))
	if err != nil {
		return Result{}, err
	}
	p, err := readOperation[pageapi.Plugins](ctx, r, "plugin.list", pageapi.PluginListArgs{Plugin: name})
	if err != nil || len(p.Items) != 1 {
		if err == nil {
			err = errors.New("it is not listed")
		}
		return readFailed(Result{Message: fmt.Sprintf("created %s. Review access with code-foundry plugin enable %s", name, name)}, "plugin.list", err), nil
	}
	copied := p.Items[0]
	dir := cmp.Or(copied.DevPath, copied.Dir)
	out := PluginNew{Result: pluginscaffold.Result{Dir: dir, Files: []string{}, Finish: []string{}}, Plugin: &copied}
	return Result{Message: fmt.Sprintf("created %s in %s. Review access with code-foundry plugin enable %s", copied.Name, dir, copied.Name), JSON: out}, nil
}

// formatPluginNew is plugin.new's output and exit code: the next step, or the commands
// that finish the module when the go step failed.
func formatPluginNew(res pluginscaffold.Result, owner, name string) (string, int) {
	dir := quoteArg(res.Dir)
	next := pluginNext
	lines := []string{fmt.Sprintf("created %s (module %s, %d files)", res.Dir, res.Module, len(res.Files))}
	code := 0
	if res.GoError != "" {
		code = 1
		lines = append(lines, "the go step failed: "+res.GoError, "finish it by hand:", "  cd "+dir)
		for _, c := range res.Finish {
			lines = append(lines, "  "+c)
		}
		lines = append(lines, "then: "+next)
	} else {
		lines = append(lines, "next: cd "+dir+" && "+next)
	}
	if owner == "" {
		lines = append(lines, "before publishing: go mod edit -module github.com/<owner>/"+pluginscaffold.DirPrefix+name)
	}
	return strings.Join(lines, "\n"), code
}

// plainArg is a shell word that needs no quotes.
var plainArg = regexp.MustCompile(`^[A-Za-z0-9_@%+=:,./-]+$`)

// quoteArg is s as one shell word.
func quoteArg(s string) string {
	if plainArg.MatchString(s) {
		return s
	}
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}
