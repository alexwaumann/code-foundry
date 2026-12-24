package publicrecord

import (
	"slices"

	"github.com/alexwaumann/code-foundry/internal/store/artifact"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Artifact is an artifact as every read and command gives it, without its versions.
func Artifact(a *artifact.Artifact) pageapi.Artifact {
	out := pageapi.Artifact{
		ID: a.ID, Kind: pageapi.ArtifactKind(a.Kind), Title: a.Title(), Description: a.Description, Icon: a.Icon,
		Files: slices.Clone(a.Files), Threads: []pageapi.ArtifactThread{}, ProjectIDs: append([]string{}, a.ProjectIDs...), CreatedAt: a.CreatedAt, UpdatedAt: a.UpdatedAt,
		Saved: a.Saved, Current: int32(a.Current),
	}
	for _, l := range a.Threads() {
		out.Threads = append(out.Threads, pageapi.ArtifactThread{
			ThreadID: l.ThreadID, Source: pageapi.ArtifactLinkSource(l.Source), ViaThreadID: l.ViaThreadID, LinkedAt: l.LinkedAt,
		})
	}
	return out
}

// ArtifactWithVersions is Artifact with its versions, for a read or a command about that one.
func ArtifactWithVersions(a *artifact.Artifact) pageapi.Artifact {
	out := Artifact(a)
	for _, v := range a.Versions {
		out.Versions = append(out.Versions, pageapi.ArtifactVersion{Number: int32(v.Number), CreatedAt: v.CreatedAt, Size: int(v.Size), ThreadID: v.ThreadID})
	}
	return out
}
