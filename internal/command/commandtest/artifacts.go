package commandtest

import (
	"context"
	"fmt"
	"path/filepath"
	"slices"
	"sync"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/artifact"
)

// Artifacts is an artifact store of these records that looks at no file. It records what it is
// asked in Did, such as "attach a-1 s-1 open", and a file that no record has gets one, "a-1", "a-2".
type Artifacts struct {
	mu   sync.Mutex
	Recs []*artifact.Artifact
	Did  []string
	Err  error
	// Residents are the threads that are resident ones (Ember's chat), for the rule of its
	// artifacts (artifact.Private).
	Residents []string
}

var _ command.ArtifactBackend = (*Artifacts)(nil)

// Snapshot is the records as they are.
func (s *Artifacts) Snapshot() *artifact.Snapshot {
	s.mu.Lock()
	defer s.mu.Unlock()
	return &artifact.Snapshot{Artifacts: slices.Clone(s.Recs)}
}

func (s *Artifacts) find(id string) (*artifact.Artifact, error) {
	for _, a := range s.Recs {
		if a.ID == id {
			return a, s.Err
		}
	}
	return nil, fmt.Errorf("%w: no artifact %s", artifact.ErrNotFound, id)
}

// KeptFrom is the rule of Ember's artifacts with Residents.
func (s *Artifacts) KeptFrom(a *artifact.Artifact, who artifact.Who) bool {
	return artifact.KeptFrom(a, who, s.resident)
}

// Shown is the rule of Ember's artifacts with Residents.
func (s *Artifacts) Shown(a *artifact.Artifact, who artifact.Who) *artifact.Artifact {
	return artifact.Shown(a, who, s.resident)
}

func (s *Artifacts) resident(id string) bool { return slices.Contains(s.Residents, id) }

// Get is a record.
func (s *Artifacts) Get(id string) (*artifact.Artifact, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.find(id)
}

// Attach finds the record by its first file, or makes one.
func (s *Artifacts) Attach(_ context.Context, threadID string, why artifact.Source, at artifact.Attachment) (*artifact.Artifact, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.Err != nil {
		return nil, false, s.Err
	}
	kind, err := artifact.KindOf(at.Files)
	if err != nil {
		return nil, false, err
	}
	i := slices.IndexFunc(s.Recs, func(a *artifact.Artifact) bool { return a.File() == at.Files[0] })
	if i < 0 {
		i = len(s.Recs)
		s.Recs = append(s.Recs, &artifact.Artifact{ID: fmt.Sprintf("a-%d", i+1), Kind: kind, GivenTitle: at.Title, Files: at.Files})
	}
	s.Did = append(s.Did, fmt.Sprintf("attach %s %s %s", s.Recs[i].ID, threadID, why))
	s.Recs[i].Links = append(s.Recs[i].Links, artifact.Link{ThreadID: threadID, Source: why})
	return s.Recs[i], true, nil
}

// Describe sets the texts that are given.
func (s *Artifacts) Describe(_ context.Context, id string, t artifact.Texts) (*artifact.Artifact, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	a, err := s.find(id)
	if err != nil {
		return nil, err
	}
	for to, text := range map[*string]*string{&a.GivenTitle: t.Title, &a.Description: t.Description, &a.Icon: t.Icon} {
		if text != nil {
			*to = *text
		}
	}
	return a, nil
}

// Link adds the thread's link or takes it out.
func (s *Artifacts) Link(_ context.Context, id, threadID string, why artifact.Source, linked bool) (*artifact.Artifact, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	a, err := s.find(id)
	if err != nil {
		return nil, false, err
	}
	s.Did = append(s.Did, fmt.Sprintf("link %s %s %s %t", id, threadID, why, linked))
	if was := a.LinkedBy(threadID); was == linked {
		return a, false, nil
	}
	a.Links = slices.DeleteFunc(a.Links, func(l artifact.Link) bool { return l.ThreadID == threadID })
	if linked {
		a.Links = append(a.Links, artifact.Link{ThreadID: threadID, Source: why})
	}
	return a, true, nil
}

// Opened only records.
func (s *Artifacts) Opened(_ context.Context, threadID, path string, why artifact.Source) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.Did = append(s.Did, fmt.Sprintf("opened %s %s %s", path, threadID, why))
}

// DeletedWith is none: there are no files.
func (s *Artifacts) DeletedWith([]string) []string { return nil }

// Find is the records that have the file.
func (s *Artifacts) Find(path string) []*artifact.Artifact {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []*artifact.Artifact
	for _, a := range s.Recs {
		if slices.Contains(a.Files, path) {
			out = append(out, a)
		}
	}
	return out
}

// Adopt finds the record of the file, or makes one that no thread links.
func (s *Artifacts) Adopt(_ context.Context, path string) (*artifact.Artifact, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.Err != nil {
		return nil, s.Err
	}
	for _, a := range s.Recs {
		if slices.Contains(a.Files, path) {
			return a, nil
		}
	}
	kind, err := artifact.KindOf([]string{path})
	if err != nil {
		return nil, err
	}
	a := &artifact.Artifact{ID: fmt.Sprintf("a-%d", len(s.Recs)+1), Kind: kind, Files: []string{path}}
	s.Recs = append(s.Recs, a)
	s.Did = append(s.Did, "adopt "+a.ID)
	return a, nil
}

// Save sets Saved; the first save is version 1, and current.
func (s *Artifacts) Save(_ context.Context, id string, saved bool) (*artifact.Artifact, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	a, err := s.find(id)
	if err != nil {
		return nil, err
	}
	s.Did = append(s.Did, fmt.Sprintf("save %s %t", id, saved))
	a.Saved = saved
	if saved && len(a.Versions) == 0 {
		a.Versions = []artifact.Version{{Number: 1, Files: []artifact.VersionFile{{Name: "f", SHA256: "x"}}}}
		a.Current = 1
	}
	if !saved && len(a.Links) == 0 {
		s.Recs = slices.DeleteFunc(s.Recs, func(r *artifact.Artifact) bool { return r == a })
	}
	return a, nil
}

// Restore makes version n current, which it must have.
func (s *Artifacts) Restore(_ context.Context, id string, n int) (artifact.Restored, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	a, err := s.find(id)
	if err != nil {
		return artifact.Restored{}, err
	}
	if a.Version(n) == nil {
		return artifact.Restored{}, fmt.Errorf("%w: artifact %s has no version %d", artifact.ErrNotFound, id, n)
	}
	s.Did = append(s.Did, fmt.Sprintf("restore %s %d", id, n))
	a.Current = n
	return artifact.Restored{Artifact: a}, nil
}

// Deleting is all of its files, as if they were in the artifacts folder.
func (s *Artifacts) Deleting(id string) (artifact.Deleting, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	a, err := s.find(id)
	if err != nil {
		return artifact.Deleting{}, err
	}
	return artifact.Deleting{Files: slices.Clone(a.Files), Versions: len(a.Versions)}, nil
}

// Delete drops the record.
func (s *Artifacts) Delete(_ context.Context, id string) (artifact.Deleting, error) {
	d, err := s.Deleting(id)
	if err != nil {
		return d, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.Recs = slices.DeleteFunc(s.Recs, func(r *artifact.Artifact) bool { return r.ID == id })
	s.Did = append(s.Did, "delete "+id)
	return d, nil
}

// KeptFile is /kept/<id>/<n>/<i>/<the file's name>.
func (s *Artifacts) KeptFile(id string, n, i int) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	a, err := s.find(id)
	if err != nil {
		return "", err
	}
	if a.Version(n) == nil || i >= len(a.Files) {
		return "", fmt.Errorf("%w: artifact %s has no version %d", artifact.ErrNotFound, id, n)
	}
	return fmt.Sprintf("/kept/%s/%d/%d/%s", id, n, i, filepath.Base(a.Files[i])), nil
}
