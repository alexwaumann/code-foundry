package command

import (
	"context"
	"fmt"
	"reflect"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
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

// EditWorkspaceParams is what Workspace.Edit takes; what is left empty stays.
type EditWorkspaceParams struct {
	Name string
	// Projects to take out (id or name; an id names an unregistered member too) and to add (id,
	// name, or an absolute path inside one). Taking out comes first.
	Remove, Add []string
	// A member after the edit (id or name) or "workspace". Empty: it stays, or moves on when it
	// was taken out.
	DefaultPrimary string
	// The folder a rooted workspace's root moved to, under home.
	RootPath string
	// Undoing is the part of an earlier edit that this one puts back (undo.run), nil for any
	// other call: it is done only while the workspace still stands as that edit left it.
	Undoing *workspace.Change
}

// WorkspaceBackend is what the workspace.* commands need of internal/api's Workspace.
type WorkspaceBackend interface {
	List(context.Context) ([]*v1.Workspace, error)
	Create(context.Context, CreateWorkspaceParams) (*v1.Workspace, error)
	// Edit checks every part of p, then saves all of them or none.
	Edit(ctx context.Context, ref string, p EditWorkspaceParams) (*v1.Workspace, error)
	Remove(ctx context.Context, ref string) error
	// Stands is how the part c of an earlier edit stands now (workspace.Manager.Stands).
	Stands(c workspace.Change) (undo.Where, string)
	// GoneStands is how the workspace that a remove forgot stands now (workspace.Manager.GoneStands).
	GoneStands(g workspace.Gone) (undo.Where, string)
	// Restore puts back the workspace that a remove forgot (workspace.Manager.Restore).
	Restore(ctx context.Context, g workspace.Gone) (*v1.Workspace, error)
	// FinishGone moves the folder that a remove kept aside on to the Trash, once its undo ended
	// (workspace.Manager.FinishGone).
	FinishGone(g workspace.Gone)
}

// RegisterWorkspace registers workspace.new, workspace.list, workspace.edit, workspace.rename,
// workspace.remove, workspace.instructions.edit and workspace.restore (the undo's alone).
// Messages name projects (the registry's project names), not ids. A workspace is a saved set
// of projects with a managed dir for the instructions and skills that span them; it has no
// branch and no worktrees (a thread's project set and branch decide those). folders adds the
// repositories of a root folder as projects (workspace.new with only a root).
func RegisterWorkspace(r *Registry, b WorkspaceBackend, folders FolderBackend) error {
	// A workspace is named by id or name, activeWord for the active one (a row's), else the
	// active one (the GUI's, or --context-workspace) where the arg is optional.
	wsArg := ArgSpec{Name: "workspace", Type: String, Context: ContextWorkspace, Description: "Workspace id or name (default: the active workspace)"}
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
	// workspace.edit's says `active` too, which a row of its gives (Set Workspace Root).
	editWsArg := wsArg
	editWsArg.Description = "Workspace id or name (default, or `" + activeWord + "`: the active workspace)"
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
			Name:         "workspace.edit",
			Page:         &PageAction{Changes: []string{"undo.list", "workspace.list"}},
			JSON:         workspaceJSON,
			NoKeybinding: true,
			Title:        "Edit Workspace",
			Description: "Change a workspace in one step: its name, the projects in it (taken out first, then added; threads keep " +
				"their projects), where new threads start (a project, or workspace: its folder; a project named workspace wins " +
				"over the keyword), or the folder a workspace with a root moved to (its links are made again). Every part is " +
				"checked first, then all of them are saved or none. Nothing on disk changes but the links.",
			Category: "Workspace",
			Args: []ArgSpec{
				picked(positional(editWsArg), PickWorkspace),
				{Name: "name", Type: String, Description: "A new name (names are unique, whatever their case)"},
				{Name: "add-project", Type: String, Repeatable: true, ID: ProjectID, Description: "Projects to add (id, name, or absolute path), comma-separated or repeated"},
				{Name: "remove-project", Type: String, Repeatable: true, Description: "Projects to take out (id or name), before those added"},
				{Name: "primary", Type: String, Description: "Where new threads start: a project of the workspace after the edit (id or name), or workspace"},
				{Name: "root", Type: Path, Description: "The folder the workspace's root moved to, under home"},
			},
			// Not in the palette: the root is chosen when a workspace is made from a folder, and moving it
			// is rare and the CLI's (--root). The row stays for a chord bound to it before 1.0.0.
			Rows: []Row{{Args: map[string]string{"workspace": activeWord}, Title: "Set Workspace Root", Ask: []string{"root"}, NoPalette: true}},
			// Only taking a project out asks: nothing else here loses anything.
			Confirm:      "Remove {remove-project} from the workspace? Nothing on disk is deleted, and its threads keep their checkouts; new threads in the workspace no longer check it out.",
			ConfirmLabel: "Remove",
			ConfirmIf:    func(_ context.Context, _ Context, a Args) bool { return a.String("remove-project") != "" },
			// The GUI names projects by their ids: the prompt says their names, and the workspace's.
			DynamicConfirm: func(ctx context.Context, c Context, a Args) (string, string) {
				w, _ := ws(c, a)
				name := r.projectNamer(ctx)
				q := removeProjectConfirm(ctx, b, mapNames(splitList(a.String("remove-project")), name), w)
				// The rest of the call waits with it, and a yes carries it out.
				var also []string
				// A question cannot refuse, so a character that the user would not see is written out.
				if n := a.String("name"); n != "" {
					also = append(also, "renames it to "+legible(n))
				}
				if adds := splitList(a.String("add-project")); len(adds) == 1 {
					also = append(also, "adds the project "+legible(name(adds[0])))
				} else if len(adds) > 1 {
					also = append(also, "adds the projects "+andList(legibles(mapNames(adds, name))))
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
			Dialog:        editWorkspaceDialog(b, ws),
			// Taking a project out is asked only where its undo, with every part of the call, is
			// shown: the window's own controls, and the user's click in a page.
			Undo: workspaceUndo(b, editLabel(r, b, ws), true),
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				w, err := ws(c, a)
				if err != nil {
					return Result{}, err
				}
				undoing, err := undoingChange(ctx)
				if err != nil {
					return Result{}, err
				}
				p := EditWorkspaceParams{Name: strings.TrimSpace(a.String("name")), Remove: splitList(a.String("remove-project")),
					Add: splitList(a.String("add-project")), DefaultPrimary: a.String("primary"), RootPath: a.Path("root"), Undoing: undoing}
				if p.Name == "" && len(p.Remove) == 0 && len(p.Add) == 0 && p.DefaultPrimary == "" && p.RootPath == "" {
					return Result{}, InvalidArg("workspace", "say what to change: --name, --add-project, --remove-project, --primary or --root")
				}
				name := r.projectNamer(ctx)
				res, err := b.Edit(ctx, w, p)
				if err != nil {
					return Result{}, err
				}
				var did []string
				if len(p.Remove) > 0 {
					did = append(did, "removed "+strings.Join(mapNames(p.Remove, name), ", "))
				}
				if len(p.Add) > 0 {
					did = append(did, "added "+strings.Join(mapNames(p.Add, name), ", "))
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
			Page:        &PageAction{Changes: []string{"undo.list", "workspace.list"}},
			JSON:        workspaceJSON,
			Title:       "Rename Workspace",
			Description: "Rename a workspace (names are unique, whatever their case).",
			Category:    "Workspace",
			Args: []ArgSpec{
				picked(positional(wsArg), PickWorkspace),
				{Name: "name", Type: String, Required: true, Positional: true, Description: "New name"},
			},
			Undo: workspaceUndo(b, renameLabel(b, ws), false),
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				w, err := ws(c, a)
				if err != nil {
					return Result{}, err
				}
				res, err := b.Edit(ctx, w, EditWorkspaceParams{Name: a.String("name")})
				if err != nil {
					return Result{}, err
				}
				return workspaceResult("renamed workspace "+describeWorkspace(publicrecord.Workspace(res), r.projectNamer(ctx)), res)
			},
		},
		Command{
			Name:  "workspace.remove",
			Page:  &PageAction{Changes: []string{"undo.list", "workspace.list"}},
			JSON:  NoJSON,
			Title: "Remove Workspace",
			Description: "Forget a workspace. Its folder goes to the Trash with its instructions and skills once its undo has run out; " +
				"for a workspace with a root, only the links go (the root is yours). Projects, worktrees and threads stay.",
			Category: "Workspace",
			Args: []ArgSpec{
				{Name: "workspace", Type: String, Required: true, Positional: true, Context: ContextWorkspace, Pick: PickWorkspace,
					Description: "Workspace id or name (default: the active workspace)"},
			},
			Confirm:       "Remove the workspace “{workspace}”?",
			ConfirmDetail: "Its folder goes to the Trash with its instructions and skills, unless it has a root folder: that stays with everything in it. The projects stay.",
			ConfirmLabel:  "Remove workspace",
			// Says which: a synthetic workspace's files go to the Trash (once the undo has run out), a
			// rooted one's root stays.
			DynamicConfirm: func(ctx context.Context, _ Context, a Args) (string, string) {
				return removeWorkspaceConfirm(ctx, b, a.String("workspace"))
			},
			// Its undo puts everything back, the folder too, from where the app kept it: where the
			// toast shows it, nothing asks first.
			Undo:          workspaceRemoveUndo(b, ws),
			SpeaksForUser: true,
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				w := a.String("workspace")
				if err := b.Remove(ctx, w); err != nil {
					return Result{}, err
				}
				return Result{Message: "removed workspace " + w}, nil
			},
		},
		workspaceInstructionsEdit(r, b),
		workspaceRestoreCommand(b),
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

// editWorkspaceDialog is workspace.edit's dialog: the workspace's name, its projects and where
// new threads start, with what the call gives in place of what it has. The root is not in it:
// moving it is rare and the CLI's.
func editWorkspaceDialog(b WorkspaceBackend, ws func(Context, Args) (string, error)) *AppDialog {
	dlg := &AppDialog{View: ViewWorkspaceEdit, Name: "the Edit Workspace dialog", Shows: "workspace.list"}
	dlg.Params = func(ctx context.Context, c Context, a Args) (map[string]string, error) {
		if err := notInDialog(a, dlg, "root"); err != nil {
			return nil, err
		}
		ref, err := ws(c, a)
		if err != nil {
			return nil, err
		}
		// The window names workspaces by id; one that does not exist is refused here, not in the dialog.
		w, err := findWorkspace(ctx, b, ref)
		if err != nil {
			return nil, err
		}
		return givenParams(a, map[string]string{"workspace": w.GetId()}, "name", "add-project", "remove-project", "primary"), nil
	}
	return dlg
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
