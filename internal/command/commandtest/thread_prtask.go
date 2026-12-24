package commandtest

import (
	"context"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// PullRequestOwner is a call of Thread.PullRequestOwner.
type PullRequestOwner struct {
	ID        string
	RepoSlugs []string
	Number    int
}

// PullRequestOwner answers Owners[id], else id itself.
func (s *Thread) PullRequestOwner(_ context.Context, id string, repoSlugs []string, number int) (string, error) {
	if err := s.do(PullRequestOwner{id, repoSlugs, number}); err != nil {
		return "", err
	}
	owner, ok := s.Owners[id]
	if !ok {
		owner = id
	}
	return owner, nil
}

// AddThreadNote is a call of Thread.AddNote.
type AddThreadNote struct {
	ThreadID, Text string
}

// AddNote echoes the note as an item "i-note".
func (s *Thread) AddNote(_ context.Context, threadID, text string) (*v1.ThreadItem, error) {
	if err := s.do(AddThreadNote{threadID, text}); err != nil {
		return nil, err
	}
	return &v1.ThreadItem{Id: "i-note"}, nil
}
