package command

import (
	"context"
	"fmt"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/store/artifact"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The library and the versions: artifact.save, artifact.delete, and the version that
// artifact.edit makes current and artifact.open shows. The store keeps the files
// (internal/store/artifact, versions.go and restore.go).

// versionArg is an artifact's version, by its number.
func versionArg(description string) ArgSpec {
	return ArgSpec{Name: "version", Type: Int, Description: description}
}

// versionLines are an artifact's versions under its line in artifact.list, newest first.
func versionLines(a pageapi.Artifact) string {
	if len(a.Versions) == 0 {
		return ""
	}
	var b strings.Builder
	b.WriteString("\nversions:")
	for i := len(a.Versions) - 1; i >= 0; i-- {
		v := a.Versions[i]
		mark := " "
		if v.Number == a.Current {
			mark = "*"
		}
		by := ""
		if v.ThreadID != "" {
			by = " by " + v.ThreadID
		}
		fmt.Fprintf(&b, "\n%s %d  %s  %s%s%s", mark, v.Number, v.CreatedAt.Local().Format(time.DateTime), byteSize(v.Size), by, besideNote(v))
	}
	return b.String()
}

// besideNote says how many files beside a page a version keeps, and how many it could not.
func besideNote(v pageapi.ArtifactVersion) string {
	switch {
	case v.Assets == 0 && v.AssetsMissing == 0:
		return ""
	case v.AssetsMissing == 0:
		return fmt.Sprintf(", %s beside it", plural(v.Assets, "file"))
	default:
		return fmt.Sprintf(", %s beside it, %d missing", plural(v.Assets, "file"), v.AssetsMissing)
	}
}

// someOf is the first n of names, and how many more there are.
func someOf(names []string, n int) string {
	if len(names) <= n {
		return strings.Join(names, ", ")
	}
	return fmt.Sprintf("%s and %d more", strings.Join(names[:n], ", "), len(names)-n)
}

// restoredLines say what artifact.edit --version did.
func restoredLines(rec *artifact.Artifact, r artifact.Restored) string {
	lines := []string{fmt.Sprintf("artifact %s is at version %d: %s", rec.ID, rec.Current, strings.Join(rec.Files, ", "))}
	if len(r.Kept) > 0 {
		n := make([]string, len(r.Kept))
		for i, k := range r.Kept {
			n[i] = strconv.Itoa(k)
		}
		lines = append(lines, "what its files held is kept as version "+strings.Join(n, " and "))
	}
	if len(r.Left) > 0 {
		lines = append(lines, "left as they are, as that version has none: "+strings.Join(r.Left, ", "))
	}
	if len(r.Beside) > 0 {
		lines = append(lines, fmt.Sprintf("the files beside it are not set back, and these differ now from what version %d kept, so it may look different: %s",
			rec.Current, someOf(r.Beside, 10)))
	}
	if r.BesideMissing > 0 {
		lines = append(lines, fmt.Sprintf("version %d could not keep %s that the page loads", rec.Current, plural(r.BesideMissing, "file")))
	}
	if len(r.Working) > 0 {
		lines = append(lines, "in a turn now, and may write over it: "+strings.Join(r.Working, ", "))
	}
	return strings.Join(lines, "\n")
}

// savedArtifact is the artifact that artifact.save is about: by its id, or the one that the file
// at --path is, made one if it is none.
func savedArtifact(ctx context.Context, b ArtifactBackend, a Args, adopt bool) (*artifact.Artifact, error) {
	id, path := a.String("artifact"), a.Path("path")
	switch {
	case id != "" && path != "":
		return nil, InvalidArg("path", "give the artifact or --path, not both")
	case id != "":
		return b.Get(id)
	case path == "":
		return nil, InvalidArg("artifact", "give the artifact (its id), or --path to its file")
	case adopt:
		return b.Adopt(ctx, path)
	}
	if found := b.Find(path); len(found) > 0 {
		return found[0], nil
	}
	return nil, nil
}

// goesWhenUnsaved reports whether taking rec out of the library deletes it: no thread links it.
// It asks b, which sees every link, since what the caller is shown of rec may leave some out
// (artifacts_kept.go).
func goesWhenUnsaved(b ArtifactBackend, rec *artifact.Artifact) bool {
	if all, err := b.Get(rec.ID); err == nil {
		rec = all
	}
	return rec.Saved && len(rec.Links) == 0
}

// artifactSaveCommand is artifact.save.
func artifactSaveCommand(b ArtifactBackend) Command {
	return Command{
		Name:      "artifact.save",
		JSON:      reflect.TypeFor[pageapi.Artifact](),
		NoPalette: true,
		Title:     "Save Artifact",
		Description: fmt.Sprintf("Put an artifact in the library, or with --saved=false take it out. "+
			"A saved one stays until the user deletes it, and keeps its last %d versions: one at the end of each turn that changed it.", artifact.MaxVersions),
		Category:     artifactCategory,
		NoKeybinding: true,
		Args: []ArgSpec{
			{Name: "artifact", Type: String, Positional: true, ID: ArtifactID, Description: "The artifact's id (a-…), or give --path" + IDHelp},
			{Name: "path", Type: Path, Description: "Its file, for a file that is no artifact yet"},
			{Name: "saved", Type: Bool, Default: "true", Description: "false takes it out of the library. It then goes with the last thread that links it"},
		},
		Confirm:       "Delete “{artifact}”?",
		ConfirmDetail: "No thread uses it, so taking it out of the library deletes it.",
		ConfirmLabel:  "Delete artifact",
		ConfirmIf: func(ctx context.Context, _ Context, a Args) bool {
			rec, err := savedArtifact(ctx, artifactsFor(ctx, b), a, false)
			return err == nil && rec != nil && !a.Bool("saved") && goesWhenUnsaved(b, rec)
		},
		DynamicConfirm: func(ctx context.Context, _ Context, a Args) (string, string) {
			b := artifactsFor(ctx, b)
			rec, err := savedArtifact(ctx, b, a, false)
			if err != nil || rec == nil {
				return "", ""
			}
			_, left := deletingWhat(b, rec.ID)
			return "Delete " + artifactName(rec) + "?", "No thread uses it, so taking it out of the library deletes it." + left
		},
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			k := artifactsFor(ctx, b)
			saved := a.Bool("saved")
			rec, err := savedArtifact(ctx, k, a, saved)
			if err == nil && rec == nil {
				return Result{}, InvalidArg("path", "no artifact has the file %s", a.Path("path"))
			}
			if err != nil {
				return Result{}, artifactErr(err)
			}
			if !saved && goesWhenUnsaved(b, rec) && !ConfirmedIn(ctx) {
				// Its last link went between the question and this call.
				return Result{}, InvalidArg("saved", "no thread links artifact %s now, so taking it out deletes it: ask again", rec.ID)
			}
			// The record whole, as b has it: who the caller may not know of still links it.
			if rec, err = b.Save(ctx, rec.ID, saved); err != nil {
				return Result{}, artifactErr(err)
			}
			kept, hidden := k.(keptArtifacts)
			msg := fmt.Sprintf("saved artifact %s: %s, at version %d", rec.ID, rec.Title(), rec.Current)
			switch {
			case !saved && len(rec.Links) == 0:
				msg = fmt.Sprintf("took artifact %s out of the library and deleted it: no thread linked it", rec.ID)
			case !saved && hidden && kept.kept(rec):
				msg = fmt.Sprintf("took artifact %s out of the library: it is not listed for you any more", rec.ID)
			case !saved:
				msg = fmt.Sprintf("took artifact %s out of the library: it goes with the last thread that links it", rec.ID)
			}
			if hidden {
				rec = kept.Shown(rec, kept.who)
			}
			return Result{Message: msg, JSON: publicrecord.Artifact(rec)}, nil
		},
	}
}

// artifactName is how a question names rec: its title in quotes, else its file's name, else its id.
func artifactName(rec *artifact.Artifact) string {
	switch {
	case rec.Title() != "":
		return quoted(rec.Title())
	case rec.File() != "":
		return filepath.Base(rec.File())
	}
	return rec.ID
}

// deletingWhat says what deleting artifact id deletes ("Its versions are deleted.", "" when
// nothing is found) and what of it stays, the files outside the artifacts folder (" ~/notes/board.html
// stays.").
func deletingWhat(b ArtifactBackend, id string) (what, left string) {
	d, err := b.Deleting(id)
	if err != nil {
		return "", ""
	}
	switch {
	case d.Versions > 0:
		what = "Its versions are deleted."
	case len(d.Files) == 1:
		what = "Its file is deleted."
	case len(d.Files) > 1:
		what = "Its files are deleted."
	}
	if len(d.Left) > 0 {
		paths := make([]string, len(d.Left))
		for i, p := range d.Left {
			paths[i] = tildePath(p)
		}
		stay := " stays."
		if len(paths) > 1 {
			stay = " stay."
		}
		left = " " + strings.Join(paths, ", ") + stay
	}
	return what, left
}

// artifactDeleteCommand is artifact.delete.
func artifactDeleteCommand(b ArtifactBackend) Command {
	return Command{
		Name:      "artifact.delete",
		JSON:      reflect.TypeFor[pageapi.ArtifactDeleted](),
		NoPalette: true,
		Title:     "Delete Artifact",
		Description: "Delete an artifact, whichever threads link it: its record, its versions, and its files in the artifacts folder. " +
			"A file elsewhere, such as in a checkout, is the user's and stays. Asks the user first.",
		Category:      artifactCategory,
		NoKeybinding:  true,
		Args:          []ArgSpec{artifactArg},
		Confirm:       "Delete “{artifact}”?",
		ConfirmDetail: "This cannot be undone.",
		ConfirmLabel:  "Delete artifact",
		DynamicConfirm: func(ctx context.Context, _ Context, a Args) (string, string) {
			b := artifactsFor(ctx, b)
			rec, err := b.Get(a.String("artifact"))
			if err != nil {
				return "", ""
			}
			what, left := deletingWhat(b, rec.ID)
			return "Delete " + artifactName(rec) + "?", strings.TrimSpace(what+" This cannot be undone.") + left
		},
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			d, err := artifactsFor(ctx, b).Delete(ctx, a.String("artifact"))
			if err != nil {
				return Result{}, artifactErr(err)
			}
			out := pageapi.ArtifactDeleted{Deleted: nonNil(d.Files), Left: nonNil(d.Left), Versions: d.Versions}
			msg := "deleted artifact " + a.String("artifact")
			if len(d.Left) > 0 {
				msg += "\nleft where they are: " + strings.Join(d.Left, ", ")
			}
			return Result{Message: msg, JSON: out}, nil
		},
	}
}

// nonNil is s, or an empty list for none, for JSON that says [].
func nonNil(s []string) []string {
	if s == nil {
		return []string{}
	}
	return s
}
