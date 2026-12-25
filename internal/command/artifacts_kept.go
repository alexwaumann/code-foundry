package command

import (
	"context"
	"fmt"
	"slices"

	"github.com/alexwaumann/code-foundry/internal/store/artifact"
)

// Ember's artifacts are Ember's (artifact.Store.Private): another thread, a page or a plugin is
// answered for one as for an artifact that does not exist, and is not shown Ember among the
// links of any other. artifactsFor gives every command that reads or changes a record the store
// as its caller may see it, so that the rule is applied in one place.

// ArtifactWho is who by is, to the artifact store: the user for the window and the user's own
// terminal, and the thread of an agent. A page or a plugin is neither.
func ArtifactWho(by Asker) artifact.Who {
	w := artifact.Who{User: !by.Agent && !by.Outside}
	if by.Agent {
		w.Thread = by.Thread
	}
	return w
}

// artifactsFor is b as the caller of the command of ctx (AskerFrom) may see it. A call that no
// command makes is the daemon's own, which sees everything.
func artifactsFor(ctx context.Context, b ArtifactBackend) ArtifactBackend {
	by, ok := AskerFrom(ctx)
	if !ok {
		return b
	}
	who := ArtifactWho(by)
	if who.User {
		return b
	}
	return keptArtifacts{ArtifactBackend: b, who: who}
}

// keptArtifacts is an artifact backend with what who may not know of left out.
type keptArtifacts struct {
	ArtifactBackend
	who artifact.Who
}

func (k keptArtifacts) kept(a *artifact.Artifact) bool { return k.KeptFrom(a, k.who) }

// check is nil for an artifact that who may know of, or one that is not there (the call then
// fails as it does without the rule), and NotFound for one that is kept.
func (k keptArtifacts) check(id string) error {
	if a, err := k.ArtifactBackend.Get(id); err == nil && k.kept(a) {
		return artifact.NotFound(id)
	}
	return nil
}

// checkFiles is the error for files that are of an artifact kept from who: as for no file there.
func (k keptArtifacts) checkFiles(files []string) error {
	for _, f := range files {
		if slices.ContainsFunc(k.ArtifactBackend.Find(f), k.kept) {
			return fmt.Errorf("%w: no file at %s", artifact.ErrNotFound, f)
		}
	}
	return nil
}

func (k keptArtifacts) shown(a *artifact.Artifact, err error) (*artifact.Artifact, error) {
	if err != nil || a == nil {
		return a, err
	}
	return k.Shown(a, k.who), nil
}

func (k keptArtifacts) Get(id string) (*artifact.Artifact, error) {
	if err := k.check(id); err != nil {
		return nil, err
	}
	return k.shown(k.ArtifactBackend.Get(id))
}

func (k keptArtifacts) Find(path string) []*artifact.Artifact {
	var out []*artifact.Artifact
	for _, a := range k.ArtifactBackend.Find(path) {
		if !k.kept(a) {
			out = append(out, k.Shown(a, k.who))
		}
	}
	return out
}

func (k keptArtifacts) Attach(ctx context.Context, threadID string, why artifact.Source, a artifact.Attachment) (*artifact.Artifact, bool, error) {
	if err := k.checkFiles(a.Files); err != nil {
		return nil, false, err
	}
	if a.ID != "" {
		if err := k.check(a.ID); err != nil {
			return nil, false, err
		}
	}
	rec, linked, err := k.ArtifactBackend.Attach(ctx, threadID, why, a)
	rec, err = k.shown(rec, err)
	return rec, linked, err
}

func (k keptArtifacts) Describe(ctx context.Context, id string, t artifact.Texts) (*artifact.Artifact, error) {
	if err := k.check(id); err != nil {
		return nil, err
	}
	return k.shown(k.ArtifactBackend.Describe(ctx, id, t))
}

func (k keptArtifacts) Link(ctx context.Context, id, threadID string, why artifact.Source, linked bool) (*artifact.Artifact, bool, error) {
	if err := k.check(id); err != nil {
		return nil, false, err
	}
	rec, changed, err := k.ArtifactBackend.Link(ctx, id, threadID, why, linked)
	rec, err = k.shown(rec, err)
	return rec, changed, err
}

// Opened links nothing that who may not know of: opening its file is no way into it.
func (k keptArtifacts) Opened(ctx context.Context, threadID, path string, why artifact.Source) {
	if k.checkFiles([]string{path}) == nil {
		k.ArtifactBackend.Opened(ctx, threadID, path, why)
	}
}

func (k keptArtifacts) Adopt(ctx context.Context, path string) (*artifact.Artifact, error) {
	if err := k.checkFiles([]string{path}); err != nil {
		return nil, err
	}
	return k.shown(k.ArtifactBackend.Adopt(ctx, path))
}

func (k keptArtifacts) Save(ctx context.Context, id string, saved bool) (*artifact.Artifact, error) {
	if err := k.check(id); err != nil {
		return nil, err
	}
	return k.shown(k.ArtifactBackend.Save(ctx, id, saved))
}

func (k keptArtifacts) Restore(ctx context.Context, id string, n int) (artifact.Restored, error) {
	if err := k.check(id); err != nil {
		return artifact.Restored{}, err
	}
	return k.ArtifactBackend.Restore(ctx, id, n)
}

func (k keptArtifacts) Deleting(id string) (artifact.Deleting, error) {
	if err := k.check(id); err != nil {
		return artifact.Deleting{}, err
	}
	return k.ArtifactBackend.Deleting(id)
}

func (k keptArtifacts) Delete(ctx context.Context, id string) (artifact.Deleting, error) {
	if err := k.check(id); err != nil {
		return artifact.Deleting{}, err
	}
	return k.ArtifactBackend.Delete(ctx, id)
}

func (k keptArtifacts) KeptFile(id string, n, i int) (string, error) {
	if err := k.check(id); err != nil {
		return "", err
	}
	return k.ArtifactBackend.KeptFile(id, n, i)
}

// keptFiles is the error for files that are of an artifact kept from the caller of ctx, as for
// files that are not there: for a command that shows them before it links them.
func keptFiles(ctx context.Context, b ArtifactBackend, files []string) error {
	if k, ok := artifactsFor(ctx, b).(keptArtifacts); ok {
		return k.checkFiles(files)
	}
	return nil
}

// visibleIDs are the ids of the artifacts that the caller of ctx may know of.
func visibleIDs(ctx context.Context, b ArtifactBackend) []string {
	k := artifactsFor(ctx, b)
	var ids []string
	for _, a := range b.Snapshot().Artifacts {
		if kb, ok := k.(keptArtifacts); !ok || !kb.kept(a) {
			ids = append(ids, a.ID)
		}
	}
	return ids
}
