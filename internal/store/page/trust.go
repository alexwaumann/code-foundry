package page

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
)

const (
	TrustSandbox = "sandbox"
	TrustManual  = "manual"
)

var ErrStaleTrust = errors.New("the page's trust or permissions changed, review them again")

// trustToken is the revision an untrusted page is trusted with. It names the
// path and the decision it would replace, not the bytes, so a click from
// before a revocation cannot undo it. A precondition, never authority.
func trustToken(real string, old artifactRecord) string {
	return contentDigest(real + "\x00" + old.Revision)
}

// reviewFile offers the user to trust the page. It remains sandboxed
// without an offer, for a file that could not be rendered directly.
func (s *Store) reviewFile(a *Access) {
	old, err := s.trustRecord(a.Path)
	if err != nil || checkEntry(a.Path) != nil {
		return
	}
	a.TrustRevision = trustToken(a.Path, old)
	byThread := old.ID != "" && !old.Manual // its threads' bridge comes back
	if byThread || len(old.Decisions)+len(old.Credentials) > 0 || old.Bridge == Allowed {
		a.TrustHistory = "restore"
	}
}

// SetTrust is a host decision, distinct from creation, thread ownership
// and path-wide consent. Changes never write to the HTML file.
func (s *Store) SetTrust(ctx context.Context, path, revision, action string) (Access, error) {
	if revision == "" || s.o.StorageRoot == "" {
		return Access{}, ErrInvalidArgument
	}
	real, err := s.Resolve(path)
	if err != nil {
		return Access{}, err
	}
	switch action {
	case "trust":
		err = checkEntry(real)
	case "allow-bridge", "deny-bridge":
		// An SDK page has grouped permissions instead.
		var ed edition
		if ed, err = s.edition(ctx, real, ""); errors.Is(err, ErrUnverifiedArtifact) {
			err = ErrStaleTrust
		} else if err == nil && ed.sdk {
			err = ErrInvalidArgument
		}
	}
	if err != nil {
		return Access{}, err
	}
	if err := s.commitTrust(ctx, real, revision, action); err != nil {
		return Access{}, err
	}
	s.publish(real)
	return s.Access(ctx, real)
}

func (s *Store) commitTrust(ctx context.Context, real, revision, action string) error {
	s.storeMu.Lock()
	defer s.storeMu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	dir, key, doc, err := s.record(real)
	if err != nil {
		return err
	}
	want := doc.Revision
	if !doc.trusted() {
		want = trustToken(real, doc)
	}
	if revision != want || doc.trusted() == (action == "trust") {
		return ErrStaleTrust
	}
	switch action {
	case "trust":
		// A page trusted again gets its identity and everything saved for
		// it back, and is what it was: the user's own trust or a thread's.
		if doc.ID == "" {
			doc.ID, doc.Manual = rand.Text(), true
		}
		doc.Suspended, doc.Binding = false, rand.Text()
	case "untrust":
		doc.Suspended = true
	case "allow-bridge", "deny-bridge":
		if !doc.Manual {
			return ErrInvalidArgument
		}
		doc.Bridge = Refused
		if action == "allow-bridge" {
			doc.Bridge = Allowed
		}
	default:
		return fmt.Errorf("%w: unknown trust decision", ErrInvalidArgument)
	}
	doc.Revision = rand.Text()
	return s.saveArtifact(dir, key, doc)
}

// checkBridge refuses the bridge to a page the user stopped trusting. One
// the user trusted by hand cannot borrow an owner's bridge or an old
// path-wide answer: it has its own.
func (s *Store) checkBridge(ctx context.Context, a *Access) error {
	if s.o.StorageRoot == "" {
		return nil
	}
	doc, err := s.trustRecord(a.Path)
	if err != nil {
		return err
	}
	if doc.Suspended {
		return ErrRefused
	}
	if !doc.Manual {
		return nil
	}
	ed, err := s.edition(ctx, a.Path, "")
	if err != nil || ed.sdk || ed.Bridge != Allowed {
		return ErrRefused
	}
	a.Owner, a.Consent = "", Allowed
	return nil
}
