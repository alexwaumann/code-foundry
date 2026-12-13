package page

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"maps"
	"slices"

	"github.com/alexwaumann/code-foundry/pluginsdk"
)

var (
	ErrUnverifiedArtifact = errors.New("this page is not a verified artifact")
	ErrStalePermissions   = errors.New("review the artifact permissions again because the document or a decision changed")
)

// ArtifactPermission uses host descriptions only. Ask is a proposed group,
// never a decision stored on disk.
type ArtifactPermission struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Decision    string `json:"decision"` // allow, deny or ask
}

// PermissionSnapshot is a user-facing review, not an authorization token.
type PermissionSnapshot struct {
	Path               string               `json:"path"`
	ArtifactID         string               `json:"artifact_id"`
	DocumentID         string               `json:"document_id"`
	Revision           string               `json:"revision"`
	Groups             []ArtifactPermission `json:"groups"`
	CredentialServices map[string]string    `json:"credential_services,omitempty"`
	CredentialKeys     []string             `json:"credential_keys,omitempty"`
}

// A new plugin capability must be evaluated separately for artifacts.
// Task terminal ownership, in particular, requires an installation.
var artifactGroups = func() []ArtifactPermission {
	var groups []ArtifactPermission
	for _, group := range pluginsdk.Capabilities() {
		switch group.Name {
		case "pr.read", "pr.review", "pr.manage", "pr.tasks", "threads.read", "threads.manage", "projects.read", "app.read", pluginsdk.BackgroundActive:
			groups = append(groups, ArtifactPermission{Name: group.Name, Description: group.Description, Decision: "ask"})
		}
	}
	return groups
}()

// ArtifactGroups is the review catalog in host order, shared with the mock daemon.
func ArtifactGroups() []ArtifactPermission { return slices.Clone(artifactGroups) }

// Check the entire request before returning any of it. This also rejects
// conflicting answers for one group within a single batch.
func groupSet(allow, deny []string) (map[string]bool, error) {
	if len(allow)+len(deny) > len(artifactGroups) {
		return nil, fmt.Errorf("%w: too many artifact permissions", ErrInvalidArgument)
	}
	out := make(map[string]bool)
	for i, name := range slices.Concat(allow, deny) {
		if !slices.ContainsFunc(artifactGroups, func(g ArtifactPermission) bool { return g.Name == name }) {
			return nil, fmt.Errorf("%w: unknown or plugin-only artifact permission", ErrInvalidArgument)
		}
		if _, ok := out[name]; ok {
			return nil, fmt.Errorf("%w: repeated artifact permission %q", ErrInvalidArgument, name)
		}
		out[name] = i < len(allow)
	}
	return out, nil
}

func (doc artifactRecord) snapshot(real string, request map[string]bool) PermissionSnapshot {
	s := PermissionSnapshot{Path: real, ArtifactID: doc.ID, DocumentID: doc.DocumentID, Revision: doc.Revision, Groups: []ArtifactPermission{}}
	s.CredentialKeys = slices.Sorted(maps.Keys(doc.Credentials))
	for _, key := range s.CredentialKeys {
		if origin := doc.service(key); origin != "" {
			if s.CredentialServices == nil {
				s.CredentialServices = make(map[string]string)
			}
			s.CredentialServices[key] = origin
		}
	}
	for _, g := range artifactGroups {
		allowed, decided := doc.Decisions[g.Name]
		if !decided && !request[g.Name] {
			continue
		}
		switch {
		case allowed:
			g.Decision = "allow"
		case decided:
			g.Decision = "deny"
		}
		s.Groups = append(s.Groups, g)
	}
	return s
}

// ArtifactPermissions combines every saved answer with only the outstanding
// groups from this request. Dismissing a review leaves no new state.
func (s *Store) ArtifactPermissions(ctx context.Context, path string, request []string) (PermissionSnapshot, error) {
	groups, err := groupSet(request, nil)
	if err != nil {
		return PermissionSnapshot{}, err
	}
	real, err := s.Resolve(path)
	if err != nil {
		return PermissionSnapshot{}, err
	}
	_, doc, err := s.verifiedArtifact(ctx, real, "", nil)
	if err != nil {
		return PermissionSnapshot{}, err
	}
	return doc.snapshot(real, groups), nil
}

// PermissionChange applies to exactly the document and review the user saw.
type PermissionChange struct {
	ArtifactID, Revision string
	Allow, Deny          []string
}

// SetArtifactPermissions records all answers atomically. A verified edit
// keeps existing decisions but invalidates outstanding reviews.
func (s *Store) SetArtifactPermissions(ctx context.Context, path string, change PermissionChange) (PermissionSnapshot, error) {
	answers, err := groupSet(change.Allow, change.Deny)
	if err != nil {
		return PermissionSnapshot{}, err
	}
	if len(answers) == 0 || change.ArtifactID == "" || change.Revision == "" {
		return PermissionSnapshot{}, fmt.Errorf("%w: specify the artifact, revision and at least one decision", ErrInvalidArgument)
	}
	real, err := s.Resolve(path)
	if err != nil {
		return PermissionSnapshot{}, err
	}
	dir, doc, err := s.verifiedArtifact(ctx, real, "", nil)
	if err != nil {
		return PermissionSnapshot{}, err
	}
	if doc.ID != change.ArtifactID || doc.Revision != change.Revision {
		return PermissionSnapshot{}, ErrStalePermissions
	}
	changed, err := s.commitPermissions(ctx, dir, &doc, answers)
	if err != nil {
		return PermissionSnapshot{}, err
	}
	if changed {
		s.publish(real)
	}
	return doc.snapshot(real, nil), nil
}

func (s *Store) commitPermissions(ctx context.Context, dir string, doc *artifactRecord, answers map[string]bool) (bool, error) {
	s.storeMu.Lock()
	defer s.storeMu.Unlock()
	if err := ctx.Err(); err != nil {
		return false, err
	}
	current, err := readArtifact(dir)
	if err != nil {
		return false, err
	}
	if current.ID != doc.ID || current.Revision != doc.Revision {
		return false, ErrStalePermissions
	}
	if doc.Decisions == nil {
		doc.Decisions = make(map[string]bool)
	}
	changed := false
	for name, value := range answers {
		if old, ok := doc.Decisions[name]; !ok || old != value {
			doc.Decisions[name] = value
			changed = true
		}
	}
	if !changed {
		return false, nil
	}
	doc.Revision = rand.Text()
	return true, s.saveArtifact(dir, *doc)
}
