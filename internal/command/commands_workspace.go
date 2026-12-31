package command

import (
	"context"
	"fmt"
	"reflect"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// CreateWorkspaceParams is what Workspace.Create takes.
type CreateWorkspaceParams struct {
	Name string
	// Projects (id, name when unique, or an absolute path inside one). At least one unless
	// RootPath is set.
	Members []string
	// An absolute folder under home; empty for a synthetic workspace.
	RootPath string
	// A member (id or name) or "workspace". Empty: "workspace" for a rooted workspace,
	// else the first member given.
	DefaultPrimary string
}

// WorkspaceBackend is what the workspace.* commands need of internal/api's Workspace.
type WorkspaceBackend interface {
	List(context.Context) ([]*v1.Workspace, error)
	Create(context.Context, CreateWorkspaceParams) (*v1.Workspace, error)
	AddProject(ctx context.Context, ref, projectRef string) (*v1.Workspace, error)
	RemoveProject(ctx context.Context, ref, projectRef string) (*v1.Workspace, error)
	Rename(ctx context.Context, ref, name string) (*v1.Workspace, error)
	SetDefaultPrimary(ctx context.Context, ref, defaultPrimary string) (*v1.Workspace, error)
	SetRoot(ctx context.Context, ref, rootPath string) (*v1.Workspace, error)
	Remove(ctx context.Context, ref string) error
}

// RegisterWorkspace registers workspace.new, workspace.list, workspace.edit,
// workspace.rename and workspace.remove. Messages name projects (the registry's project
// names), not ids. A workspace is a saved set of projects with a managed dir for the
// instructions and skills that span them; it has no branch and no worktrees (a thread's
// project set and branch decide those). folders adds the repositories of a root folder
// as projects (workspace.new with only a root).
func RegisterWorkspace(r *Registry, b WorkspaceBackend, folders FolderBackend) error {
	// A workspace is named by id or name, activeWord for the active one (a row's), else the
	// active one (the GUI's, or --context-workspace) where the arg is optional.
	wsArg := ArgSpec{Name: "workspace", Type: String, Description: "Workspace id or name (default: the active workspace)"}
	ws := func(c Context, a Args) (string, error) {
		w := strings.TrimSpace(a.String("workspace"))
		if w == activeWord {
			w = ""
		}
		if w != "" {
			return w, nil
		}
		if c.ActiveWorkspaceID != "" {
			return c.ActiveWorkspaceID, nil
		}
		return "", InvalidArg("workspace", "name the workspace (an id or a name)")
	}
	return r.RegisterAll(needs(b,
		Command{
			Name:  "workspace.new",
			Page:  &PageAction{Changes: []string{"project.list", "workspace.list", "worktree.list"}},
			JSON:  workspaceJSON,
			Title: "New Workspace",
			Description: "Save a set of projects as a workspace, with a folder of its own for the instructions and skills that span them " +
				"(with root: links to the root's CLAUDE.md, AGENTS.md and .claude). With only root, every git repository directly " +
				"inside it becomes a project (ones already added are reused) and the workspace is named after the folder unless " +
				"name is given; a workspace that has that root already gets the projects it lacks (its name and primary stay). " +
				"With --ask the app's New Workspace dialog asks the user, with the name and projects that the call gives filled in, " +
				"and the call answers with the workspace once it is saved.",
			Dialog:   newWorkspaceDialog(),
			Category: "Workspace",
			Args: []ArgSpec{
				{Name: "name", Type: String, Positional: true, Description: "Workspace name (with only root: default the folder's name)"},
				{Name: "projects", Type: String, Repeatable: true, Description: "Projects (id, name, or absolute path)"},
				{Name: "root", Type: Path, Description: "A folder the workspace comes from (its CLAUDE.md, AGENTS.md and .claude reach its threads)"},
				{Name: "primary", Type: String, Description: "Where new threads start: a project, or workspace (its folder; a project named workspace wins) (default: workspace with root, else the first project)"},
			},
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				req := CreateWorkspaceParams{Name: a.String("name"), Members: splitList(a.String("projects")),
					RootPath: a.Path("root"), DefaultPrimary: a.String("primary")}
				if len(req.Members) == 0 && req.RootPath == "" {
					return Result{}, InvalidArg("projects", "argument \"projects\": name at least one project (or a root), or pass ask for the New Workspace dialog")
				}
				if len(req.Members) == 0 {
					if folders == nil {
						return Result{}, connect.NewError(connect.CodeUnimplemented, errNoBackend("workspace.new --root"))
					}
					res, err := addFolderAsWorkspace(ctx, folders, b, req, r.projectNamer(ctx))
					if w, ok := res.JSON.(*v1.Workspace); err == nil && ok {
						return workspaceResult(res.Message, w)
					}
					return res, err
				}
				if strings.TrimSpace(req.Name) == "" {
					return Result{}, InvalidArg("name", "argument \"name\": name the workspace")
				}
				w, err := b.Create(ctx, req)
				if err != nil {
					return Result{}, err
				}
				return workspaceResult("created workspace "+describeWorkspace(publicrecord.Workspace(w), r.projectNamer(ctx)), w)
			},
		},
		Command{
			Name:         "workspace.list",
			JSON:         reflect.TypeFor[pageapi.WorkspaceListResult](),
			NoPalette:    true,
			ReadOnly:     true,
			Title:        "List Workspaces",
			Description:  "List workspaces with their projects, default primary and folder; with workspace, that one.",
			Category:     "Workspace",
			NoKeybinding: true,
			Args: []ArgSpec{
				{Name: "workspace", Type: String, Positional: true, Description: "Only this workspace (id or name)"},
			},
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				// The read takes an id; a person writes a name too.
				var more map[string]any
				if ref := strings.TrimSpace(a.String("workspace")); ref != "" {
					w, err := findWorkspace(ctx, b, ref)
					if err != nil {
						return Result{}, err
					}
					more = map[string]any{"workspace": w.GetId()}
				}
				// One read, which the text shows and --json is.
				list, err := readOnce[pageapi.WorkspaceListResult](ctx, r, uctx, "workspace.list", a, more)
				if err != nil {
					return Result{}, err
				}
				if len(list.Items) == 0 {
					return Result{Message: "no workspaces", JSON: list}, nil
				}
				lines := make([]string, len(list.Items))
				name := r.projectNamer(ctx)
				for i, w := range list.Items {
					lines[i] = describeWorkspace(w, name)
				}
				return Result{Message: strings.Join(lines, "\n"), JSON: list}, nil
			},
		},
		Command{
			Name:      "workspace.edit",
			Page:      &PageAction{Changes: []string{"workspace.list"}},
			JSON:      workspaceJSON,
			NoPalette: true, NoKeybinding: true,
			Title: "Edit Workspace",
			Description: "Change what is in a workspace: add a project, take one out (threads keep their projects), set where new " +
				"threads start (a project, or workspace: its folder; a project named workspace wins over the keyword), or point a " +
				"workspace with a root at the folder it moved to (its links are made again). Nothing on disk changes but the links. " +
				"The parts run in that order and stop at the first refusal.",
			Category: "Workspace",
			Args: []ArgSpec{
				{Name: "workspace", Type: String, Required: true, Positional: true, Description: "Workspace id or name (`" + activeWord + "`: the active one)"},
				{Name: "add-project", Type: String, ID: ProjectID, Description: "Add this project (id, name, or absolute path)"},
				{Name: "remove-project", Type: String, Description: "Take this project out (id or name)"},
				{Name: "primary", Type: String, Description: "Where new threads start: a project of the workspace (id or name), or workspace"},
				{Name: "root", Type: Path, Description: "The folder the workspace's root moved to, under home"},
			},
			Rows: []Row{{Args: map[string]string{"workspace": activeWord}, Title: "Set Workspace Root", Ask: []string{"root"}}},
			// Only taking a project out asks: nothing else here loses anything.
			Confirm:      "Remove {remove-project} from the workspace? Nothing on disk is deleted, and its threads keep their checkouts; new threads in the workspace no longer check it out.",
			ConfirmLabel: "Remove",
			ConfirmIf:    func(_ context.Context, _ Context, a Args) bool { return a.String("remove-project") != "" },
			// The GUI names the project by its id: the prompt says its name, and the workspace's.
			DynamicConfirm: func(ctx context.Context, c Context, a Args) (string, string) {
				w, _ := ws(c, a)
				name := r.projectNamer(ctx)
				q := removeProjectConfirm(ctx, b, name(a.String("remove-project")), w)
				// The rest of the call waits with it, and a yes carries it out.
				var also []string
				// A question cannot refuse, so a character that the user would not see is written out.
				if p := a.String("add-project"); p != "" {
					also = append(also, "adds the project "+legible(name(p)))
				}
				if p := a.String("primary"); p != "" {
					also = append(also, "sets where new threads start to "+legible(name(p)))
				}
				if root := a.Path("root"); root != "" {
					also = append(also, "points its root at "+legible(tildePath(root)))
				}
				if q != "" && len(also) > 0 {
					q += " The same call also " + andList(also) + "."
				}
				return q, ""
			},
			SpeaksForUser: true,
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				w, err := ws(c, a)
				if err != nil {
					return Result{}, err
				}
				add, rm, primary, root := a.String("add-project"), a.String("remove-project"), a.String("primary"), a.Path("root")
				if add == "" && rm == "" && primary == "" && root == "" {
					return Result{}, InvalidArg("workspace", "say what to change: --add-project, --remove-project, --primary or --root")
				}
				name := r.projectNamer(ctx)
				var res *v1.Workspace
				var did []string
				if add != "" {
					if res, err = b.AddProject(ctx, w, add); err != nil {
						return Result{}, err
					}
					did = append(did, "added "+name(add))
				}
				if rm != "" {
					if res, err = b.RemoveProject(ctx, w, rm); err != nil {
						return Result{}, err
					}
					did = append(did, "removed "+name(rm))
				}
				if primary != "" {
					if res, err = b.SetDefaultPrimary(ctx, w, primary); err != nil {
						return Result{}, err
					}
				}
				if root != "" {
					if res, err = b.SetRoot(ctx, w, root); err != nil {
						return Result{}, err
					}
				}
				msg := "workspace " + describeWorkspace(publicrecord.Workspace(res), name)
				if len(did) > 0 {
					msg = strings.Join(did, ", ") + "; " + msg
				}
				return workspaceResult(msg, res)
			},
		},
		Command{
			Name:        "workspace.rename",
			Page:        &PageAction{Changes: []string{"workspace.list"}},
			JSON:        workspaceJSON,
			Title:       "Rename Workspace",
			Description: "Rename a workspace (names are unique, whatever their case).",
			Category:    "Workspace",
			Args: []ArgSpec{
				positional(wsArg),
				{Name: "name", Type: String, Required: true, Positional: true, Description: "New name"},
			},
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				w, err := ws(c, a)
				if err != nil {
					return Result{}, err
				}
				res, err := b.Rename(ctx, w, a.String("name"))
				if err != nil {
					return Result{}, err
				}
				return workspaceResult("renamed workspace "+describeWorkspace(publicrecord.Workspace(res), r.projectNamer(ctx)), res)
			},
		},
		Command{
			Name:      "workspace.remove",
			Page:      &PageAction{Changes: []string{"workspace.list"}},
			JSON:      NoJSON,
			NoPalette: true,
			Title:     "Remove Workspace",
			Description: "Forget a workspace. Its folder goes with its instructions and skills; for a workspace with a root, only the links " +
				"(the root is yours). Projects, worktrees and threads stay.",
			Category: "Workspace",
			Args: []ArgSpec{
				{Name: "workspace", Type: String, Required: true, Positional: true, Description: "Workspace id or name"},
			},
			Confirm:       "Remove the workspace “{workspace}”?",
			ConfirmDetail: "Its instructions and skills are deleted, unless it has a root folder: that stays with everything in it. The projects stay.",
			ConfirmLabel:  "Remove workspace",
			// Says which: a synthetic workspace's files go, a rooted one's root stays.
			DynamicConfirm: func(ctx context.Context, _ Context, a Args) (string, string) {
				return removeWorkspaceConfirm(ctx, b, a.String("workspace"))
			},
			SpeaksForUser: true,
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				w := a.String("workspace")
				if err := b.Remove(ctx, w); err != nil {
					return Result{}, err
				}
				return Result{Message: "removed workspace " + w}, nil
			},
		},
	)...)
}

// describeWorkspace is "shop (w-…): 2 projects (api, web), starts in api, folder /…",
// project ids named through name.
func describeWorkspace(w pageapi.WorkspaceSummary, name func(string) string) string {
	n := len(w.ProjectIDs)
	noun := "projects"
	if n == 1 {
		noun = "project"
	}
	s := fmt.Sprintf("%s (%s): %d %s", w.Name, w.ID, n, noun)
	if n > 0 {
		s += " (" + strings.Join(mapNames(w.ProjectIDs, name), ", ") + ")"
	}
	if p := w.DefaultPrimary; p != "" {
		if p != "workspace" {
			if n := name(p); strings.EqualFold(n, "workspace") {
				p = "project " + n + " (" + p + ")" // not the keyword
			} else {
				p = n
			}
		}
		s += ", starts in " + p
	}
	if r := w.RootPath; r != "" {
		s += ", root " + r
		if w.RootMissing {
			s += " (missing: workspace edit --root)"
		}
	}
	return s + ", folder " + w.ManagedDir
}

// newWorkspaceDialog is workspace.new's dialog, which asks for the name and the projects.
func newWorkspaceDialog() *AppDialog {
	dlg := &AppDialog{View: ViewWorkspaceNew, Name: "the New Workspace dialog", Shows: "workspace.list"}
	dlg.Params = func(_ context.Context, _ Context, a Args) (map[string]string, error) {
		if err := notInDialog(a, dlg, "root", "primary"); err != nil {
			return nil, err
		}
		return givenParams(a, map[string]string{}, "name", "projects"), nil
	}
	return dlg
}
