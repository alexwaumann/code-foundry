package command

import (
	"context"
	"errors"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/store/artifact"
)

// What the artifact.* commands, thread.artifact.link and page.open work with: the artifact store
// for the records, and the threads for the cards.

// ArtifactBackend is the artifact store as the commands use it; *artifact.Store implements it.
type ArtifactBackend interface {
	Snapshot() *artifact.Snapshot
	Get(id string) (*artifact.Artifact, error)
	Attach(ctx context.Context, threadID string, why artifact.Source, a artifact.Attachment) (rec *artifact.Artifact, linked bool, err error)
	Describe(ctx context.Context, id string, t artifact.Texts) (*artifact.Artifact, error)
	Link(ctx context.Context, id, threadID string, why artifact.Source, linked bool) (a *artifact.Artifact, changed bool, err error)
	// Opened links what the file is to the thread it was opened from, if it is an artifact.
	Opened(ctx context.Context, threadID, path string, why artifact.Source)
	// DeletedWith are the files that removing these threads deletes.
	DeletedWith(threads []string) []string
	// Find are the artifacts that the file at path is of.
	Find(path string) []*artifact.Artifact
	// Adopt is the artifact that the file at path is, made one if it is none.
	Adopt(ctx context.Context, path string) (*artifact.Artifact, error)
	// Save puts it in the library or takes it out.
	Save(ctx context.Context, id string, saved bool) (*artifact.Artifact, error)
	// Restore makes a version current and writes it to the files.
	Restore(ctx context.Context, id string, n int) (artifact.Restored, error)
	// Deleting is what Delete would delete and leave; Delete deletes it.
	Deleting(id string) (artifact.Deleting, error)
	Delete(ctx context.Context, id string) (artifact.Deleting, error)
	// KeptFile is where file i of version n is kept.
	KeptFile(id string, n, i int) (string, error)
	// KeptFrom and Shown are the rule of Ember's artifacts (artifacts_kept.go).
	KeptFrom(a *artifact.Artifact, who artifact.Who) bool
	Shown(a *artifact.Artifact, who artifact.Who) *artifact.Artifact
}

var _ ArtifactBackend = (*artifact.Store)(nil)

// AttachArtifactParams is what ArtifactAttacher.AttachArtifact takes. The texts replace those
// that the artifact has; "" keeps them.
type AttachArtifactParams struct {
	ThreadID string
	// Files are absolute paths: a page, a document, or images.
	Files []string
	// ArtifactID is the artifact that the files are of, "" to find it by them.
	ArtifactID               string
	Title, Description, Icon string
	// Again adds a card also where one is in view.
	Again bool
}

// AttachArtifactResult is what ArtifactAttacher.AttachArtifact did.
type AttachArtifactResult struct {
	ItemID   string
	Artifact *artifact.Artifact
	// Linked is false when the thread does not link it, because somebody took it off.
	Linked bool
	// Reused: ItemID is a card that was there. EarlierItemID is an older one of the same artifact.
	Reused        bool
	EarlierItemID string
}

// ArtifactAttacher puts cards and visuals in threads' conversations (internal/api's Thread).
type ArtifactAttacher interface {
	AttachArtifact(context.Context, AttachArtifactParams) (*AttachArtifactResult, error)
	// ShowVisual adds an HTML fragment to the thread's reply and gives its item's id.
	ShowVisual(ctx context.Context, threadID, html, title string) (itemID string, err error)
}

// noArtifacts stands in for either where the daemon has none.
type noArtifacts struct{}

var errNoArtifacts = connect.NewError(connect.CodeUnimplemented, errors.New("this daemon keeps no artifacts"))

func (noArtifacts) Snapshot() *artifact.Snapshot { return &artifact.Snapshot{} }
func (noArtifacts) Get(string) (*artifact.Artifact, error) {
	return nil, errNoArtifacts
}
func (noArtifacts) Attach(context.Context, string, artifact.Source, artifact.Attachment) (*artifact.Artifact, bool, error) {
	return nil, false, errNoArtifacts
}
func (noArtifacts) Describe(context.Context, string, artifact.Texts) (*artifact.Artifact, error) {
	return nil, errNoArtifacts
}
func (noArtifacts) Link(context.Context, string, string, artifact.Source, bool) (*artifact.Artifact, bool, error) {
	return nil, false, errNoArtifacts
}
func (noArtifacts) Opened(context.Context, string, string, artifact.Source) {}
func (noArtifacts) DeletedWith([]string) []string                           { return nil }
func (noArtifacts) Find(string) []*artifact.Artifact                        { return nil }
func (noArtifacts) Adopt(context.Context, string) (*artifact.Artifact, error) {
	return nil, errNoArtifacts
}
func (noArtifacts) Save(context.Context, string, bool) (*artifact.Artifact, error) {
	return nil, errNoArtifacts
}
func (noArtifacts) Restore(context.Context, string, int) (artifact.Restored, error) {
	return artifact.Restored{}, errNoArtifacts
}
func (noArtifacts) Deleting(string) (artifact.Deleting, error) {
	return artifact.Deleting{}, errNoArtifacts
}
func (noArtifacts) Delete(context.Context, string) (artifact.Deleting, error) {
	return artifact.Deleting{}, errNoArtifacts
}
func (noArtifacts) KeptFile(string, int, int) (string, error)      { return "", errNoArtifacts }
func (noArtifacts) KeptFrom(*artifact.Artifact, artifact.Who) bool { return false }
func (noArtifacts) Shown(a *artifact.Artifact, _ artifact.Who) *artifact.Artifact {
	return a
}
func (noArtifacts) AttachArtifact(context.Context, AttachArtifactParams) (*AttachArtifactResult, error) {
	return nil, errNoArtifacts
}
func (noArtifacts) ShowVisual(context.Context, string, string, string) (string, error) {
	return "", errNoArtifacts
}

// artifactErr is an artifact store's error as the commands return it.
func artifactErr(err error) error {
	switch {
	case errors.Is(err, artifact.ErrNotFound):
		return connect.NewError(connect.CodeNotFound, err)
	case errors.Is(err, artifact.ErrInvalidArgument):
		return connect.NewError(connect.CodeInvalidArgument, err)
	case errors.Is(err, artifact.ErrGuarded):
		return connect.NewError(connect.CodePermissionDenied, err)
	case errors.Is(err, artifact.ErrDiskFull):
		return Passing("%w", err) // once there is room again
	case errors.Is(err, artifact.ErrTampered):
		return connect.NewError(connect.CodeFailedPrecondition, err)
	}
	return err
}

// openedBy is why a thread links an artifact that uctx's call opens beside it.
func openedBy(uctx Context) artifact.Source {
	if uctx.FromUser() {
		return artifact.ByUser
	}
	return artifact.Opened
}
