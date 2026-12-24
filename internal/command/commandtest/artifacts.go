package commandtest

import (
	"context"
	"fmt"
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
