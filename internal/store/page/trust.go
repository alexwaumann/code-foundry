package page

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"

	"github.com/alexwaumann/code-foundry/internal/bridge"
)

var (
	// ErrUnverifiedArtifact: there is no trusted document to serve for the request.
	ErrUnverifiedArtifact = errors.New("this page is not trusted, or it changed since it was opened")
	// ErrStaleTrust: the decision was made against a trust that has changed since.
	ErrStaleTrust = errors.New("the page's trust or saved keys changed, review them again")
)

// trustToken is the revision an untrusted page is trusted with. It names the
// path and the decision it would replace, not the bytes, so a click from
// before a revocation cannot undo it. A precondition, never authority.
func trustToken(real string, old artifactRecord) string {
	return contentDigest(real + "\x00" + old.Revision)
}

// reviewFile offers the user to trust the page. It remains sandboxed
// without an offer, for a file that could not be rendered directly.
func (s *Store) reviewFile(ctx context.Context, a *Access) {
	old, err := s.trustRecord(ctx, a.Path)
	if err != nil || checkEntry(a.Path) != nil {
		return
	}
	a.TrustRevision = trustToken(a.Path, old)
	if len(old.Credentials) > 0 {
		a.TrustHistory = "restore"
	}
}

// SetTrust trusts the page at path or stops trusting it (action "trust" or
// "untrust"), the user's decision alone. It never writes to the HTML file.
func (s *Store) SetTrust(ctx context.Context, path, revision, action string) (Access, error) {
	if revision == "" || s.o.StorageRoot == "" || action != "trust" && action != "untrust" {
		return Access{}, fmt.Errorf("%w: a trust decision is trust or untrust, with the page's revision", ErrInvalidArgument)
	}
	real, err := s.Resolve(path)
	if err != nil {
		return Access{}, err
	}
	if action == "trust" {
		if err := checkEntry(real); err != nil {
			return Access{}, err
		}
	}
	if err := s.commitTrust(ctx, real, revision, action == "trust"); err != nil {
		return Access{}, err
	}
	s.publish(real)
	return s.Access(ctx, real)
}

// DismissUpdate keeps that the user says the trusted page at path works as it is, although it was
// written for an earlier contract. The page's trust and what hangs on it stay as they are.
func (s *Store) DismissUpdate(ctx context.Context, path string) (Access, error) {
	real, err := s.Resolve(path)
	if err != nil {
		return Access{}, err
	}
	if err := s.dismissUpdate(ctx, real); err != nil {
		return Access{}, err
	}
	s.publish(real)
	return s.Access(ctx, real)
}

func (s *Store) dismissUpdate(ctx context.Context, real string) error {
	s.storeMu.Lock()
	defer s.storeMu.Unlock()
	dir, key, doc, err := s.record(ctx, real)
	if err != nil {
		return err
	}
	if !doc.trusted() {
		return ErrRefused
	}
	// The record of a page trusted by its place is made up at each read. Written down, it says
	// the same.
	doc.UpdateDismissed = bridge.Contract
	return s.saveArtifact(dir, key, doc)
}

func (s *Store) commitTrust(ctx context.Context, real, revision string, trust bool) error {
	s.storeMu.Lock()
	defer s.storeMu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	dir, key, doc, err := s.record(ctx, real)
	if err != nil {
		return err
	}
	want := doc.Revision
	if !doc.trusted() {
		want = trustToken(real, doc)
	}
	if revision != want || doc.trusted() == trust {
		return ErrStaleTrust
	}
	if trust {
		// A page trusted again gets its identity and everything saved for
		// it back, and is what it was: the user's own trust or a thread's.
		if doc.ID == "" {
			doc.ID, doc.Manual = rand.Text(), true
		}
		doc.Binding = rand.Text()
	}
	doc.Suspended = !trust
	doc.Revision = rand.Text()
	return s.saveArtifact(dir, key, doc)
}
