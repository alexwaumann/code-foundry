package command

import (
	"cmp"
	"context"
	"fmt"
	"reflect"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/store/artifact"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// ArtifactAttached is artifact.attach's --json.
type ArtifactAttached struct {
	ThreadID string           `json:"threadId"`
	Artifact pageapi.Artifact `json:"artifact"`
	ItemID   string           `json:"itemId" doc:"Its card in the thread's conversation."`
	Reused   bool             `json:"reused,omitempty" doc:"A card of it was added since the user last wrote, so there is no other: itemId is that one."`
	Warnings []string         `json:"warnings" doc:"What a page misses to look and fit right, and what the thread should know of the card."`
}

const (
	// WarnShownBefore takes the earlier card's item id.
	WarnShownBefore = "this thread attached it before (%s), and both cards open it as it is now: an edit needs no other card"
	// WarnNotLinked: somebody took the artifact off the thread.
	WarnNotLinked = "this thread does not link it, because somebody took it off: only an edit, or the user, links it again"
)

// artifactIcons are the icons that the app draws an artifact with.
const artifactIcons = "activity/chart/dashboard/calendar/checklist/document/table/code/page"

// attachCommand is artifact.attach.
func (d ViewDeps) attachCommand() Command {
	return Command{
		Name:         "artifact.attach",
		JSON:         reflect.TypeFor[ArtifactAttached](),
		NoPalette:    true,
		Title:        "Attach Artifact",
		Description:  "Add a card for a page, a document or images to the thread, and link it.",
		Category:     artifactCategory,
		NoKeybinding: true,
		// The CLI outside a thread too, so that it reaches runAttach's "needs a thread" (and works
		// there with --thread) rather than "not available in this context".
		When: hasThreadOrCLI,
		Args: []ArgSpec{
			{Name: "path", Type: Path, Required: true, Positional: true, Repeatable: true,
				Description: "An HTML or Markdown file under home, or images"},
			{Name: "title", Type: String, Description: "Default: what the file calls itself"},
			{Name: "description", Type: String, Description: "Subtitle"},
			{Name: "icon", Type: String, Description: artifactIcons},
			{Name: "artifact", Type: String, ID: ArtifactID, Description: "Put these files in the place of this artifact's: images made anew, a file that moved"},
			{Name: "again", Type: Bool, Description: "Repeat the card"},
			{Name: "thread", Type: String, Context: ContextThread, ID: ThreadID,
				Description: "Default: yours"},
		},
		Run: d.runAttach,
	}
}

func (d ViewDeps) runAttach(ctx context.Context, _ Context, a Args) (Result, error) {
	id := a.String("thread")
	if id == "" {
		return Result{}, InvalidArg("thread", "needs a thread to attach it to (--thread, or run it inside a thread)")
	}
	files := strings.Split(a.Path("path"), "\n")
	name, base := id, ""
	if d.Thread != nil {
		t, err := d.Thread.Get(ctx, id, false)
		if err != nil {
			return Result{}, err
		}
		id = cmp.Or(t.GetId(), id)
		name, base = cmp.Or(t.GetName(), id), t.GetWorktreePath()
	}
	kind, err := artifact.KindOf(files)
	if err != nil {
		return Result{}, InvalidArg("path", "%s", strings.TrimPrefix(err.Error(), artifact.ErrInvalidArgument.Error()+": "))
	}
	if kind == artifact.Page {
		if err := d.refuseSelfContained(ctx, base, files[0]); err != nil {
			return Result{}, err
		}
	}
	// What the caller may not know of is no artifact to it: the attach goes through the threads'
	// store, so the rule is checked here (artifacts_kept.go).
	k, kept := artifactsFor(ctx, d.Artifacts).(keptArtifacts)
	if kept {
		if err := k.checkFiles(files); err != nil {
			return Result{}, artifactErr(err)
		}
		if id := a.String("artifact"); id != "" {
			if err := k.check(id); err != nil {
				return Result{}, artifactErr(err)
			}
		}
	}
	res, err := d.Attach.AttachArtifact(ctx, AttachArtifactParams{
		ThreadID: id, Files: files, ArtifactID: a.String("artifact"), Title: a.String("title"), Description: a.String("description"), Icon: a.String("icon"), Again: a.Bool("again"),
	})
	if err != nil {
		return Result{}, err
	}
	rec := res.Artifact
	if kept {
		rec = k.Shown(rec, k.who)
	}
	out := ArtifactAttached{ThreadID: id, Artifact: publicrecord.Artifact(rec), ItemID: res.ItemID, Reused: res.Reused, Warnings: []string{}}
	msg := fmt.Sprintf("attached %s to thread %s: artifact %s", strings.Join(files, ", "), name, res.Artifact.ID)
	if out.Reused {
		msg = fmt.Sprintf("updated the card that thread %s has of artifact %s (%s): it opens the artifact as it is now, so an edit needs no other card", name, res.Artifact.ID, strings.Join(files, ", "))
	}
	if kind == artifact.Page {
		out.Warnings = append(out.Warnings, d.pageWarnings(ctx, base, files[0])...)
		msg += "\n" + NextCheckLine(files[0], len(out.Warnings))
	}
	// What follows is about the card, and no check of the file.
	if res.EarlierItemID != "" && !a.Bool("again") {
		out.Warnings = append(out.Warnings, fmt.Sprintf(WarnShownBefore, res.EarlierItemID))
	}
	if !res.Linked {
		out.Warnings = append(out.Warnings, WarnNotLinked)
	}
	return Result{JSON: out, Message: msg, Warnings: out.Warnings}, nil
}
