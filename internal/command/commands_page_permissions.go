package command

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"connectrpc.com/connect"

	pagestore "github.com/alexwaumann/code-foundry/internal/store/page"
)

func getPagePermissions(b PageBackend, path ArgSpec) Command {
	return Command{
		Name: "page.permissions.get", Title: "Review Artifact Permissions", Category: pageCategory,
		Description: "Show the saved answers for a verified HTML artifact. Include requested groups to see which still need an answer. Only for the app or a CLI outside a thread.",
		NoPalette:   true, NoKeybinding: true, NoIndex: true, ReadOnly: true,
		Args: []ArgSpec{path, {Name: "request", Type: String, Repeatable: true, Description: "A capability group to review, e.g. pr.read. Repeat for several."}},
		Run: permissionCommand(b, func(ctx context.Context, a Args) (pagestore.PermissionSnapshot, error) {
			return b.ArtifactPermissions(ctx, a.Path("path"), permissionNames(a.String("request")))
		}),
	}
}

func setPagePermissions(b PageBackend, path ArgSpec) Command {
	return Command{
		Name: "page.permissions.set", Title: "Change Artifact Permissions", Category: pageCategory,
		Description: "Save Allow or Deny for one or more groups together. Use the artifact and revision from page.permissions.get. Only for the app or a CLI outside a thread.",
		NoPalette:   true, NoKeybinding: true, NoIndex: true, Page: PageState,
		Args: []ArgSpec{
			path,
			{Name: "artifact", Type: String, Required: true, Description: "Artifact ID from the review"},
			{Name: "revision", Type: String, Required: true, Description: "Revision from the review"},
			{Name: "allow", Type: String, Repeatable: true, Description: "A capability group to allow. Repeat for several."},
			{Name: "deny", Type: String, Repeatable: true, Description: "A capability group to deny or revoke. Repeat for several."},
		},
		Run: permissionCommand(b, func(ctx context.Context, a Args) (pagestore.PermissionSnapshot, error) {
			return b.SetArtifactPermissions(ctx, a.Path("path"), pagestore.PermissionChange{
				ArtifactID: a.String("artifact"), Revision: a.String("revision"),
				Allow: permissionNames(a.String("allow")), Deny: permissionNames(a.String("deny")),
			})
		}),
	}
}

func permissionNames(raw string) []string {
	if raw == "" {
		return nil
	}
	return strings.Split(raw, "\n")
}

func permissionCommand(b PageBackend, run func(context.Context, Args) (pagestore.PermissionSnapshot, error)) func(context.Context, Context, Args) (Result, error) {
	return func(ctx context.Context, caller Context, a Args) (Result, error) {
		// A page click or an Invoke confirmation cannot turn its script,
		// a plugin or a thread's CLI into a permission editor.
		if !caller.FromWindow() && !(caller.Origin == OriginCLI && caller.CallerThreadID == "") {
			return Result{}, connect.NewError(connect.CodePermissionDenied, errors.New("only the user can review or change artifact permissions, in the app or with the CLI outside a thread"))
		}
		if b == nil {
			return Result{}, errNoPages
		}
		p, err := run(ctx, a)
		if err != nil {
			return Result{}, pageErr(err)
		}
		var msg strings.Builder
		fmt.Fprintf(&msg, "%s\nArtifact %s\nRevision %s", p.Path, p.ArtifactID, p.Revision)
		for _, group := range p.Groups {
			fmt.Fprintf(&msg, "\n%s  %s  %s", group.Decision, group.Name, group.Description)
		}
		return Result{Message: msg.String(), JSON: p}, nil
	}
}
