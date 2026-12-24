package command

import (
	"context"
	"fmt"
	"reflect"
	"strings"
	"text/tabwriter"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/store/artifact"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// ArtifactDeps are what the commands on artifacts' records work with. What opens or attaches one
// is among the View commands (commands_artifact_open.go, commands_artifact_attach.go), with
// which it shares the tabs and the checks of a page.
type ArtifactDeps struct {
	Artifacts ArtifactBackend
	Thread    ThreadGetter
}

// RegisterArtifact registers artifact.list, artifact.edit and thread.artifact.link.
func RegisterArtifact(r *Registry, d ArtifactDeps) error {
	if d.Artifacts == nil {
		d.Artifacts = noArtifacts{}
	}
	r.SetIDLister(ArtifactID, func(context.Context) ([]string, error) {
		all := d.Artifacts.Snapshot().Artifacts
		ids := make([]string, len(all))
		for i, a := range all {
			ids[i] = a.ID
		}
		return ids, nil
	})
	return r.RegisterAll(artifactListCommand(r), artifactEditCommand(d.Artifacts), threadArtifactLinkCommand(d))
}

// artifactListCommand is artifact.list. It prints the read of the same name.
func artifactListCommand(r *Registry) Command {
	return Command{
		Name:         "artifact.list",
		JSON:         reflect.TypeFor[pageapi.ArtifactListResult](),
		NoPalette:    true,
		ReadOnly:     true,
		Title:        "List Artifacts",
		Description:  "The artifacts that threads link, the latest change first. In a thread, its own unless a flag says which; --thread= for all.",
		Category:     artifactCategory,
		NoKeybinding: true,
		Args: []ArgSpec{
			{Name: "artifact", Type: String, Positional: true, ID: ArtifactID, Description: "Only this one"},
			{Name: "thread", Type: String, ID: ThreadID, Description: "Only those this thread links"},
			{Name: "project", Type: String, ID: ProjectID, Description: "Only those a thread of this project links"},
			{Name: "limit", Type: Int, Default: "50", Description: "At most this many, up to 200"},
			{Name: "after", Type: String, Description: "next of the page before"},
		},
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			more := map[string]any{}
			if own := uctx.AskingThread(); own != "" && !a.Has("artifact") && !a.Has("thread") && !a.Has("project") && !a.Blank("thread") {
				more["thread"] = own
			}
			page, err := readOnce[pageapi.ArtifactListResult](ctx, r, uctx, "artifact.list", a, more)
			if err != nil {
				return Result{}, err
			}
			return Result{Message: artifactLines(page), JSON: page}, nil
		},
	}
}

func artifactLines(page pageapi.ArtifactListResult) string {
	if len(page.Items) == 0 {
		return "no artifacts"
	}
	var b strings.Builder
	w := tabwriter.NewWriter(&b, 0, 0, 2, ' ', 0)
	for _, a := range page.Items {
		where := ""
		if len(a.Files) > 0 {
			where = a.Files[0]
		}
		if n := len(a.Files) - 1; n > 0 {
			where += fmt.Sprintf(" and %d more", n)
		}
		threads := make([]string, len(a.Threads))
		for i, t := range a.Threads {
			threads[i] = t.ThreadID
		}
		_, _ = fmt.Fprintf(w, "%s\t%s\t%s\t%s\t%s\n", a.ID, a.Kind, a.Title, where, strings.Join(threads, " "))
	}
	_ = w.Flush()
	if page.More {
		fmt.Fprintf(&b, "more: --after %s\n", page.Next)
	}
	return strings.TrimSuffix(b.String(), "\n")
}

// artifactEditCommand is artifact.edit.
func artifactEditCommand(b ArtifactBackend) Command {
	return Command{
		Name:         "artifact.edit",
		JSON:         reflect.TypeFor[pageapi.Artifact](),
		NoPalette:    true,
		Title:        "Edit Artifact",
		Description:  `Change what an artifact says of itself. What is left out stays; "" takes a text away.`,
		Category:     artifactCategory,
		NoKeybinding: true,
		Args: []ArgSpec{
			artifactArg,
			{Name: "title", Type: String, Description: `"" for what its file calls itself`},
			{Name: "description", Type: String, Description: "Subtitle"},
			{Name: "icon", Type: String, Description: artifactIcons},
		},
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			text := func(name string) *string {
				if !a.Given(name) && !a.Blank(name) {
					return nil
				}
				s := a.String(name)
				return &s
			}
			t := artifact.Texts{Title: text("title"), Description: text("description"), Icon: text("icon")}
			if t == (artifact.Texts{}) {
				return Result{}, InvalidArg("title", "nothing to change: give a title, a description or an icon")
			}
			rec, err := b.Describe(ctx, a.String("artifact"), t)
			if err != nil {
				return Result{}, artifactErr(err)
			}
			return Result{Message: fmt.Sprintf("changed artifact %s: %s", rec.ID, rec.Title()), JSON: publicrecord.Artifact(rec)}, nil
		},
	}
}

// threadArtifactLinkCommand is thread.artifact.link.
func threadArtifactLinkCommand(d ArtifactDeps) Command {
	return Command{
		Name:      "thread.artifact.link",
		JSON:      reflect.TypeFor[pageapi.ThreadArtifactLinked](),
		NoPalette: true,
		Title:     "Link Artifact to Thread",
		Description: "Link an artifact to a thread by hand, or take it off. It links itself when the thread attaches, edits or opens it; " +
			"once taken off, only when the thread edits it or the user gives it to the thread.",
		Category: "Thread",
		When:     hasThreadOrCLI,
		Args: []ArgSpec{
			artifactArg,
			{Name: "thread", Type: String, Context: ContextThread, ID: ThreadID, Description: "Default: yours"},
			{Name: "linked", Type: Bool, Default: "true", Description: "false takes it off; the threads above keep theirs"},
		},
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			id := a.String("thread")
			if id == "" {
				return Result{}, InvalidArg("thread", "needs a thread (--thread, or run it inside a thread)")
			}
			name := id
			if d.Thread != nil {
				res, err := d.Thread.Get(ctx, connect.NewRequest(&v1.GetThreadRequest{Id: id}))
				if err != nil {
					return Result{}, err
				}
				id, name = res.Msg.GetThread().GetId(), threadLabel(res.Msg.GetThread())
			}
			rec, changed, err := d.Artifacts.Link(ctx, a.String("artifact"), id, artifact.Manual, a.Bool("linked"))
			if err != nil {
				return Result{}, artifactErr(err)
			}
			msg := map[[2]bool]string{
				{true, true}: "linked artifact %s to thread %s", {true, false}: "artifact %s is linked to thread %s already",
				{false, true}: "took artifact %s off thread %s", {false, false}: "artifact %s is not linked to thread %s",
			}[[2]bool{a.Bool("linked"), changed}]
			return Result{
				Message: fmt.Sprintf(msg, rec.ID, name),
				JSON:    pageapi.ThreadArtifactLinked{ThreadID: id, Changed: changed, Artifact: publicrecord.Artifact(rec)},
			}, nil
		},
	}
}
