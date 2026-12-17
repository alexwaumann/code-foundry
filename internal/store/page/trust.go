package page

import (
	"context"
	"crypto/rand"
	"database/sql"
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

// answer is what the user said about a page's access to Code Foundry when that was a
// question apart from its trust. Nothing asks it or writes it any more.
type answer int

const (
	unanswered answer = iota
	allowed
	refused
)

// olderTrust is the trust in the page at real as it follows from what was kept before trust
// was the only question. None of it is changed. In order:
//
//   - the user refused the page access: not trusted, whoever made it;
//   - it has a record, or lies in a thread's own pages directory: trusted;
//   - the user allowed it access: trusted, by the user;
//   - a thread's agent wrote it (an owner row from before records existed): trusted. Its
//     record is written now, because the row goes with the thread. A page a thread only
//     showed is not trusted: the row does not say who made it.
//
// Called with storeMu held, for a record that is neither settled nor suspended.
func (s *Store) olderTrust(ctx context.Context, real, dir, key string, doc artifactRecord) (artifactRecord, error) {
	said := doc.Bridge
	if said == unanswered {
		var err error
		if said, err = s.olderAnswer(ctx, real); err != nil {
			return doc, err
		}
	}
	made := doc.ID != "" || s.pagesThread(real) != ""
	wrote := false
	if !made && said == unanswered {
		var err error
		if wrote, err = s.agentWrote(ctx, real); err != nil || !wrote {
			return doc, err
		}
	}
	if doc.ID == "" {
		doc.ID, doc.Manual = contentDigest("page:"+real), !made && !wrote
		doc.Revision = contentDigest("revision:" + doc.ID)
	}
	doc.Suspended = said == refused
	if !wrote {
		return doc, nil
	}
	doc.Settled = true
	return doc, s.saveArtifact(dir, key, doc)
}

// olderAnswer is the newest answer kept in page_consent for the page at real.
func (s *Store) olderAnswer(ctx context.Context, real string) (answer, error) {
	key, err := s.newest(ctx, "page_consent", real)
	if err != nil || key == "" {
		return unanswered, err
	}
	var yes bool
	err = s.o.DB.QueryRowContext(ctx, `SELECT allowed FROM page_consent WHERE path = ?`, key).Scan(&yes)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return unanswered, nil
	case err != nil:
		return unanswered, fmt.Errorf("page: the older answer for %s: %w", real, err)
	case yes:
		return allowed, nil
	}
	return refused, nil
}

// agentWrote reports an existing thread whose agent wrote the page at real while it was
// trusted, or before trust was recorded (edited is the other case).
func (s *Store) agentWrote(ctx context.Context, real string) (bool, error) {
	claims, err := s.claims(ctx, real)
	for _, c := range claims {
		if c.how == Written {
			return true, nil
		}
	}
	return false, err
}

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
	// The record may have been made up from what was kept before trust was the only question.
	// Written down, it says the same.
	doc.Settled, doc.UpdateDismissed = true, bridge.Contract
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
	doc.Suspended, doc.Settled = !trust, true
	doc.Revision = rand.Text()
	return s.saveArtifact(dir, key, doc)
}
