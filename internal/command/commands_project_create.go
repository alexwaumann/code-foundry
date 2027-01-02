package command

import (
	"context"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// PublishProjectParams is what Project.Publish takes.
type PublishProjectParams struct {
	ProjectID string
	// GitHub user or organization login.
	Owner string
	// Repository name on GitHub; the project's name when empty.
	Name string
	// PUBLIC, INTERNAL or PRIVATE.
	Visibility v1.RepositoryVisibility
}

// NewProjectBackend is what project.new, project.publish and project.delete need of
// internal/api's Project.
type NewProjectBackend interface {
	Create(ctx context.Context, name string) (*v1.Project, error)
	Publish(context.Context, PublishProjectParams) (*v1.Project, error)
	// Delete deletes the project, and with untouched only while its folder holds nothing but
	// what project.new made.
	Delete(ctx context.Context, id string, untouched bool) error
}

// HasOriginFunc reports whether the context's project has an "origin" remote. Nil
// means never.
type HasOriginFunc func(Context) bool

// DeletableFunc reports whether the context's project is directly inside the projects
// directory (made by project.new), so project.delete may remove it. Nil means never.
type DeletableFunc func(Context) bool

// NewProjectDeps are project.new's, project.publish's and project.delete's dependencies.
type NewProjectDeps struct {
	// Backend runs them; nil registers them failing with Unimplemented.
	Backend NewProjectBackend
	// NotGit and HasOrigin gate project.publish: a git project without origin.
	NotGit    NotGitFunc
	HasOrigin HasOriginFunc
	// Deletable gates project.delete.
	Deletable DeletableFunc
	// Folder is the folder of the project with id, which project.delete's question names; ""
	// when it is not known (nil, too), and the question says "Its folder".
	Folder func(ctx context.Context, id string) string
	// Removals back project.delete's undo, as they do project.remove's; nil records none.
	Removals ProjectRemovals
}

// ViewProjectPublish is the ShowView name that opens the publish dialog for the project in its
// "project" param, with what else the call gives: project.publish with ask.
const ViewProjectPublish = "project.publish"

// hasOriginReason is why project.publish is unavailable for a project with origin.
const hasOriginReason = "project already has an origin remote"

// notDeletableReason is why project.delete is unavailable for a project elsewhere.
const notDeletableReason = "project is not in the projects directory; use Remove Project"

// publishVisibilities maps project.publish's visibility to the proto enum.
var publishVisibilities = map[string]v1.RepositoryVisibility{
	"public":   v1.RepositoryVisibility_REPOSITORY_VISIBILITY_PUBLIC,
	"internal": v1.RepositoryVisibility_REPOSITORY_VISIBILITY_INTERNAL,
	"private":  v1.RepositoryVisibility_REPOSITORY_VISIBILITY_PRIVATE,
}

// RegisterNewProjects registers project.new, project.publish and project.delete. In the
// app, the Add Project dialog's New tab invokes project.new (and project.delete, confirmed,
// when the new project is cancelled), and project.publish opens the publish dialog
// (its owner and visibility pickers); the CLI runs all three directly, and project.publish
// without an owner and a visibility opens that dialog in the windows.
func RegisterNewProjects(r *Registry, d NewProjectDeps) error {
	b := d.Backend
	notGit := d.NotGit.or()
	hasOrigin := d.HasOrigin
	if hasOrigin == nil {
		hasOrigin = func(Context) bool { return false }
	}
	deletable := d.Deletable
	if deletable == nil {
		deletable = func(Context) bool { return false }
	}
	return r.RegisterAll(needs(b,
		Command{
			Name:  "project.new",
			Page:  &PageAction{Changes: []string{"project.list", "worktree.list"}},
			JSON:  projectJSON,
			Title: "New Project",
			Description: "Start an empty project in ~/.code-foundry/projects/<name>: `git init` on the default branch " +
				"(init.defaultBranch, else main) and an empty initial commit. Refuses when that folder exists.",
			Category: "Project",
			Args: []ArgSpec{
				{Name: "name", Type: String, Required: true, Positional: true,
					Description: "Folder name: letters, digits, -, _ and . (not starting with .)"},
			},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				project, err := b.Create(ctx, a.String("name"))
				if err != nil {
					return Result{}, err
				}
				return projectResult("created "+project.GetName()+" in "+project.GetPath()+" ("+project.GetId()+")", project)
			},
		},
		Command{
			Name: "project.publish",
			// pr.get: whether a project has its GitHub repository decides if a new thread clones it (work).
			Page: &PageAction{
				Changes: []string{"pr.get", "project.list", "worktree.list"},
				// gh repo create gets 5 minutes, then the project is read again.
				Takes: 6 * time.Minute,
			},
			JSON:  projectJSON,
			Title: "Publish to GitHub",
			Description: "Create a GitHub repository for a git project without an origin remote and push it, with " +
				"`gh repo create <owner>/<name> --source <project> --remote origin --push`. Organizations may refuse " +
				"some visibilities; gh's error is shown as is. With --ask the app's publish dialog asks the user, with what the call gives filled in, " +
				"and the call answers with the project once it is published.",
			Dialog:   &AppDialog{View: ViewProjectPublish, Name: "the publish dialog", Shows: "project.list", Threads: true},
			Category: "Project",
			Args: []ArgSpec{
				// From the CLI the working directory's project: the thread prompt points an agent
				// at this verb from its worktree. Only this project verb defaults so; the others
				// change or remove what they name, and stay explicit.
				{Name: "project", Type: String, Required: true, Context: ContextProject, ID: ProjectID, DefaultToCwd: true, Pick: PickProject,
					Description: ProjectRefHelp + " (CLI default: the working directory's project)"},
				{Name: "owner", Type: String, Description: "GitHub user or organization"},
				{Name: "name", Type: String, Description: "Repository name on GitHub (default: the project's name)"},
				{Name: "visibility", Type: Enum, Enum: []string{"public", "internal", "private"},
					Description: "Repository visibility"},
			},
			When: func(c Context) bool { return hasProject(c) && !notGit(c) && !hasOrigin(c) },
			WhyUnavailable: func(c Context) string {
				if why := notGit.whyNotGit(c); why != "" {
					return why
				}
				if hasProject(c) && hasOrigin(c) {
					return hasOriginReason
				}
				return ""
			},
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				vis, owner := a.String("visibility"), a.String("owner")
				switch {
				case owner == "" && vis == "":
					return Result{}, InvalidArg("owner", "give the owner and the visibility, or pass ask for the app's publish dialog")
				case owner == "":
					return Result{}, InvalidArg("owner", "give the owner with the visibility")
				case vis == "":
					return Result{}, InvalidArg("visibility", "give the visibility with the owner")
				}
				project, err := b.Publish(ctx, PublishProjectParams{
					ProjectID: a.String("project"), Owner: owner, Name: a.String("name"), Visibility: publishVisibilities[vis],
				})
				if err != nil {
					return Result{}, err
				}
				msg := "published " + project.GetName()
				if slug := project.GetGithubSlug(); slug != "" {
					msg += " to https://github.com/" + slug
				}
				msg += " (" + vis + ")"
				return projectResult(msg, project)
			},
		},
		Command{
			Name: "project.delete",
			// pr.get: whether a project has its GitHub repository decides if a new thread clones it (work).
			// The rest as project.remove's: the delete is a removal, which its reply shows done.
			Page: &PageAction{Changes: []string{"action.list", "action.output", "action.runs", "diff.file", "diff.get", "git.branch.list", "pr.get",
				"project.list", "undo.list", "workspace.list", "worktree.list"}},
			JSON:  NoJSON,
			Title: "Delete Project",
			Description: "Stop tracking a project made by New Project and move its folder in ~/.code-foundry/projects to the Trash. " +
				"Only projects there can be deleted. Its undo brings back the project, its folder, its actions and its places in workspaces: " +
				"the app keeps the folder until the undo runs out, then moves it to the Trash. Where it cannot keep it, the folder goes to " +
				"the Trash at once and there is no undo; where the Trash refuses it too (its volume has none), nothing is deleted. " +
				"Its worktrees stay where they are, and a repository on GitHub is not touched.",
			Category: "Project",
			Args: []ArgSpec{
				{Name: "project", Type: String, Required: true, Positional: true, Context: ContextProject, ID: ProjectID, Pick: PickProject, Description: ProjectRefHelp},
				// The Add Project dialog's: it deletes a project whose publish was refused without a question.
				{Name: "untouched", Type: Bool, Internal: ForWindow,
					Description: "Only while the folder holds nothing but what project.new made; otherwise it stays and the call is refused"},
			},
			When: func(c Context) bool { return hasProject(c) && deletable(c) },
			WhyUnavailable: func(c Context) string {
				if hasProject(c) && !deletable(c) {
					return notDeletableReason
				}
				return ""
			},
			Confirm:       deleteConfirm("{project}"),
			ConfirmDetail: deleteDetail(""),
			ConfirmLabel:  "Delete project",
			// The GUI passes the id: the question names the project and its folder.
			DynamicConfirm: func(ctx context.Context, _ Context, a Args) (string, string) {
				id := a.String("project")
				folder := ""
				if d.Folder != nil {
					folder = d.Folder(ctx, id)
				}
				return deleteConfirm(legible(r.projectNamer(ctx)(id))), deleteDetail(folder)
			},
			SpeaksForUser: true,
			Undo:          projectDeleteUndo(d.Removals),
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				id := a.String("project")
				name := r.projectNamer(ctx)(id)
				if err := b.Delete(ctx, id, a.Bool("untouched")); err != nil {
					return Result{}, err
				}
				return Result{Message: deletedMessage(ctx, name)}, nil
			},
		},
	)...)
}

// deleteConfirm is project.delete's question for the project called name.
func deleteConfirm(name string) string {
	return "Delete “" + name + "” and its folder?"
}

// deleteDetail is the text under project.delete's question, for the project's folder ("" when
// it is not known).
func deleteDetail(folder string) string {
	what := "Its folder"
	if folder != "" {
		what = legible(tildePath(folder))
	}
	return what + " goes to the Trash with everything in it. GitHub is not touched."
}
