package plugin

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

var artifactCommands = map[string]string{
	"thread.list": "threads.read", "thread.get": "threads.read",
	"project.list": "projects.read", "workspace.list": "projects.read",
	"pr.checks": "pr.read",
}

// Artifacts have no implicit thread, project, or caller identity. Only
// explicit arguments enter the registry. Never pass CLI output to HTML.
func (m *Manager) readArtifactCommand(ctx context.Context, name, raw string, spec pluginsdk.PageCommandSpec) ResourceSnapshot {
	cmd, ok := m.opts.Commands.Get(name)
	if !ok || !cmd.ReadOnly || cmd.Name != name {
		return ResourceSnapshot{Err: fmt.Errorf("%w: %s is unavailable", ErrFailedPrecondition, name)}
	}
	if name == "thread.get" {
		// Linked plugin pages continue to use their host-supplied ID.
		spec.Args = []string{"id"}
	}
	args, err := frontendArgs(raw, cmd, spec)
	if err != nil {
		return ResourceSnapshot{Err: fmt.Errorf("%w: %w", ErrInvalidArgument, err)}
	}
	switch name {
	case "thread.get":
		if strings.TrimSpace(args["id"]) == "" {
			return ResourceSnapshot{Err: fmt.Errorf("%w: name a thread with id", ErrInvalidArgument)}
		}
	case "pr.checks":
		slug, err := gh.NormalizeSlug(args["repo-slug"])
		if err != nil || args["number"] == "" {
			return ResourceSnapshot{Err: fmt.Errorf("%w: specify repo-slug and a positive number", ErrInvalidArgument)}
		}
		args["repo-slug"] = slug
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	res, err := m.opts.Commands.Invoke(ctx, command.Context{Origin: command.OriginPage}, name, args)
	if errors.Is(err, command.ErrInvalidArgs) {
		return ResourceSnapshot{Err: fmt.Errorf("%w: %w", ErrInvalidArgument, err)}
	}
	if err != nil || res.ExitCode != 0 {
		return ResourceSnapshot{Err: fmt.Errorf("%w: %s could not complete", ErrFailedPrecondition, name)}
	}
	out := artifactProjection(name, res.JSON)
	if out == nil {
		return ResourceSnapshot{Err: fmt.Errorf("%w: unexpected %s result", ErrFailedPrecondition, name)}
	}
	data, err := (command.Result{JSON: out}).EncodeJSON()
	return resourceResult([]byte(data), err)
}

// Construct fresh SDK records. Registry responses can include session IDs,
// reports, workspace instructions and repository remotes. Future fields do
// not become part of an artifact grant by accident.
func artifactProjection(name string, value any) any {
	switch name {
	case "thread.list":
		if list, ok := value.(*v1.ListThreadsResponse); ok && list != nil {
			out := &v1.ListThreadsResponse{}
			for _, t := range list.Threads {
				out.Threads = append(out.Threads, artifactThread(t))
			}
			return out
		}
	case "thread.get":
		if t, ok := value.(*v1.Thread); ok && t != nil {
			return artifactThread(t)
		}
	case "project.list":
		if list, ok := value.(*v1.ListProjectsResponse); ok && list != nil {
			out := &v1.ListProjectsResponse{}
			for _, p := range list.Projects {
				out.Projects = append(out.Projects, &v1.Project{Id: p.GetId(), Name: p.GetName(), Path: p.GetPath(), GithubSlug: p.GetGithubSlug()})
			}
			return out
		}
	case "workspace.list":
		if list, ok := value.(*v1.ListWorkspacesResponse); ok && list != nil {
			out := &v1.ListWorkspacesResponse{}
			for _, w := range list.Workspaces {
				out.Workspaces = append(out.Workspaces, &v1.Workspace{Id: w.GetId(), Name: w.GetName(), Members: w.GetMembers(), RootPath: w.GetRootPath()})
			}
			return out
		}
	case "pr.checks":
		if checks, ok := value.(command.PullRequestChecksJSON); ok {
			out := command.PullRequestChecksJSON{
				Repo: checks.Repo, Number: checks.Number, URL: checks.URL,
				HeadSHA: checks.HeadSHA, LastError: checks.LastError, Checks: []command.CheckRunJSON{},
			}
			for _, c := range checks.Checks {
				out.Checks = append(out.Checks, command.CheckRunJSON{Name: c.Name, Status: c.Status, Conclusion: c.Conclusion, Provider: c.Provider, URL: c.URL})
			}
			return out
		}
	}
	return nil
}

func artifactThread(t *v1.Thread) *v1.Thread {
	return &v1.Thread{
		Id: t.GetId(), Name: t.GetName(), Status: t.GetStatus(), Model: t.GetModel(),
		StatusReason: t.GetStatusReason(), Branch: t.GetBranch(), ProjectId: t.GetProjectId(),
		CreatedAt: t.GetCreatedAt(), LastActivityAt: t.GetLastActivityAt(),
		ArchivedAt: t.GetArchivedAt(), Pinned: t.GetPinned(),
	}
}
