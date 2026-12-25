package command

import (
	"cmp"
	"context"
	"fmt"
	"path/filepath"
	"reflect"
	"strings"
	"text/tabwriter"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// FileOpenInDeps are file.open-in's dependencies.
type FileOpenInDeps struct {
	// Desktop opens a worktree's folder or file in an editor, or shows it in Finder, as a
	// gitops op. Nil: file.open-in fails with Unimplemented.
	Desktop DesktopBackend
	// Workspace finds a workspace, whose folder is its root or its own folder under the config
	// home. Nil: only a worktree or a path.
	Workspace WorkspaceBackend
	// Settings says where the settings file is. Nil: no --settings.
	Settings SettingsBackend
	// Reveal shows a workspace's folder or the settings file in Finder. Nil: RevealInFinder.
	Reveal RevealFunc
}

// RegisterFileOpenIn registers file.open-in, which opens a file or a folder in an editor or in
// Finder: the worktree's (Open Worktree in Editor, cmd+shift+o), a workspace's (the workspace
// page's Open in list, its Folder row's ⋯ and the index row's menu), or the settings file. And
// file.apps, the editors it opens in, a read that needs no backend.
func RegisterFileOpenIn(r *Registry, d FileOpenInDeps) error {
	reveal := d.Reveal
	if reveal == nil {
		reveal = RevealInFinder
	}
	inWorkspace := func(c Context) bool { return !hasActiveWorktree(c) && c.ActiveWorkspaceID != "" }
	where := func(worktree, workspace string) func(Context) string {
		return func(c Context) string {
			if inWorkspace(c) {
				return workspace
			}
			return worktree
		}
	}
	available := func(c Context) bool {
		return hasActiveWorktree(c) || c.ActiveWorkspaceID != "" || c.ActiveView == "" || c.ActiveView == "projects"
	}
	return r.RegisterAll(Command{
		Name:         "file.open-in",
		JSON:         NoJSON,
		Title:        "Open Worktree in Editor",
		DynamicTitle: where("", "Open Workspace in Editor"),
		Description: "Open a file or a folder in the configured editor (default: $VISUAL/$EDITOR if it is a GUI editor, else Cursor, VS Code, Zed, or Sublime Text), " +
			"in another installed editor (--app, a bundle id from file.apps), or show it in Finder (--app com.apple.finder). " +
			"Without a path it is the worktree, else the workspace's folder (its root when it has one, else its own folder).",
		Category:    "Worktree",
		Keybindings: []string{"cmd+shift+o"},
		Args: []ArgSpec{
			{Name: "path", Type: Path, Positional: true, Description: "A file or a folder (default: --base itself)"},
			{Name: "base", Type: Path, Context: ContextWorktree, DefaultToCwd: true, Description: "The worktree or folder the path is in, and what opens without one (default: the active worktree; CLI: the working directory)"},
			{Name: "line", Type: Int, Description: "Line to open the file at (VS Code, Cursor, Windsurf, Zed, Sublime Text); not with --app"},
			{Name: "app", Type: String, Description: "Open with this installed editor app instead: its bundle id (`file apps` lists them); com.apple.finder shows it in Finder"},
			notForPages(ArgSpec{Name: "workspace", Type: String, Description: "A workspace's folder in place of --base: its id or name (default without a worktree: the active workspace)"}),
			notForPages(ArgSpec{Name: "settings", Type: Bool, Description: "The settings file, in place of a path"}),
		},
		Rows: []Row{
			{Args: map[string]string{"app": pageapi.Finder}, Title: "Open Worktree in Finder",
				DynamicTitle: where("", "Open Workspace in Finder"), Description: "Show the worktree folder, or the workspace's, in Finder."},
			{Args: map[string]string{"settings": "true", "app": pageapi.Finder}, Title: "Open Settings File in Finder",
				Description: "Show the settings file in Finder.", Category: "Settings"},
		},
		Run: func(ctx context.Context, c Context, a Args) (Result, error) {
			app := strings.TrimSpace(a.String("app"))
			if a.Int("line") < 0 {
				return Result{}, InvalidArg("line", "line %d is negative", a.Int("line"))
			}
			if a.Bool("settings") {
				if d.Settings == nil {
					return Result{}, connect.NewError(connect.CodeUnimplemented, fmt.Errorf("file.open-in --settings is not available here"))
				}
				if a.Given("path") || a.Given("workspace") {
					return Result{}, InvalidArg("settings", "the settings file is the path: give no other")
				}
				s, err := d.Settings.Get(ctx)
				if err != nil {
					return Result{}, err
				}
				return openOutside(ctx, d, reveal, app, filepath.Dir(s.GetPath()), s.GetPath(), a.Int("line"), true)
			}
			dir, own := a.Path("base"), false
			if ref := strings.TrimSpace(a.String("workspace")); ref != "" || (dir == "" && c.ActiveWorkspaceID != "") {
				if d.Workspace == nil {
					return Result{}, connect.NewError(connect.CodeUnimplemented, fmt.Errorf("file.open-in --workspace is not available here"))
				}
				w, err := findWorkspace(ctx, d.Workspace, cmp.Or(ref, c.ActiveWorkspaceID))
				if err != nil {
					return Result{}, err
				}
				dir, own = workspaceFolder(w), true
			}
			if dir == "" {
				return Result{}, InvalidArg("base", "name what to open: a path, --base, or --workspace")
			}
			return openOutside(ctx, d, reveal, app, dir, a.Path("path"), a.Int("line"), own)
		},
		When:           available,
		WhyUnavailable: func(Context) string { return "no worktree or workspace is active" },
	}, Command{
		Name:         "file.apps",
		JSON:         reflect.TypeFor[pageapi.FileAppsResult](),
		NoIndex:      true,
		NoPalette:    true,
		ReadOnly:     true,
		Title:        "List Editor Apps",
		Description:  "List the editors installed as apps (VS Code, Cursor, Zed, Devin, Sublime Text, JetBrains IDEs, Xcode) that `file open-in --app` opens with, and Finder, with their icons.",
		Category:     "Worktree",
		NoKeybinding: true,
		Args:         []ArgSpec{{Name: "refresh", Type: Bool, Description: "Look for installed apps again instead of using the list found earlier"}},
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			// One read, which the text shows and --json is.
			list, err := readOnce[pageapi.FileAppsResult](ctx, r, uctx, "file.apps", a, nil)
			if err != nil {
				return Result{}, err
			}
			return Result{Message: formatEditorApps(list.Items), JSON: list}, nil
		},
	})
}

// openOutside opens dir, or the file path in it, in the editor app (the configured one for ""),
// or shows it in Finder. own is a folder that is no worktree, such as a workspace's: Finder
// shows it without a gitops op, as the app's own Open in Finder did.
func openOutside(ctx context.Context, d FileOpenInDeps, reveal RevealFunc, app, dir, path string, line int, own bool) (Result, error) {
	if app == pageapi.Finder && own {
		at := cmp.Or(path, dir)
		if err := reveal(ctx, at); err != nil {
			return Result{}, err
		}
		return Result{Message: "revealed " + at}, nil
	}
	if d.Desktop == nil {
		return Result{}, connect.NewError(connect.CodeUnimplemented, fmt.Errorf("file.open-in is not available here"))
	}
	if app == pageapi.Finder {
		res, err := opResult(d.Desktop.Reveal(ctx, dir, path))
		res.JSON = nil
		return res, err
	}
	res, err := opResult(d.Desktop.OpenEditor(ctx, OpenEditorParams{WorktreePath: dir, File: path, Line: uint32(max(line, 0)), App: app}))
	res.JSON = nil
	return res, err
}

// formatEditorApps is file.apps' table.
func formatEditorApps(apps []pageapi.EditorApp) string {
	if len(apps) == 0 {
		return "no known editor app found in /Applications or ~/Applications"
	}
	var sb strings.Builder
	tw := tabwriter.NewWriter(&sb, 0, 4, 2, ' ', 0)
	_, _ = fmt.Fprintln(tw, "NAME\tBUNDLE ID\tPATH")
	for _, a := range apps {
		_, _ = fmt.Fprintf(tw, "%s\t%s\t%s\n", a.Name, a.BundleID, a.Path)
	}
	_ = tw.Flush()
	return strings.TrimRight(sb.String(), "\n")
}
