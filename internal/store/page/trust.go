package page

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"os"
)

const (
	TrustSandbox = "sandbox"
	TrustManual  = "manual"
)

var ErrStaleTrust = errors.New("the page or its permissions changed, review the current file again")

// Include the old revision so a trust click cannot silently replace new
// permissions or credentials. The token is a precondition, never authority.
func trustRevision(real string, file, old artifactRecord) string {
	return contentDigest(real + "\x00" + file.File + "\x00" + file.Digest + "\x00" + old.Revision)
}

func fileForTrust(ctx context.Context, real string, body io.Writer) (artifactRecord, error) {
	fi, err := os.Lstat(real)
	if err != nil {
		return artifactRecord{}, err
	}
	if !fi.Mode().IsRegular() || fi.Size() > MaxArtifactDocument {
		return artifactRecord{}, ErrArtifactTooLarge
	}
	return fingerprint(ctx, real, fi.Size(), body)
}

func (s *Store) trustRecord(real string) (artifactRecord, error) {
	s.storeMu.Lock()
	defer s.storeMu.Unlock()
	dir, _ := s.storageOf(real)
	if dir == "" {
		return artifactRecord{}, ErrUnverifiedArtifact
	}
	return readArtifact(dir)
}

// A preview remains sandboxed when we can't issue a review. Avoid holding
// storeMu while hashing a potentially large untrusted file.
func (s *Store) reviewFile(ctx context.Context, a *Access) {
	old, err := s.trustRecord(a.Path)
	if err != nil {
		return
	}
	file, err := fileForTrust(ctx, a.Path, nil)
	if err != nil {
		return
	}
	same := file.File == old.File && file.Digest == old.Digest
	if same && !old.Suspended {
		return
	}
	a.TrustRevision = trustRevision(a.Path, file, old)
	if len(old.Decisions)+len(old.Credentials) > 0 {
		a.TrustHistory = "replace"
		if same {
			a.TrustHistory = "restore"
		}
	}
}

// SetTrust is a host decision, distinct from generation, thread ownership
// and path-wide consent. Changes never write to the HTML file.
func (s *Store) SetTrust(ctx context.Context, path, revision, action string) (Access, error) {
	if revision == "" || s.o.StorageRoot == "" {
		return Access{}, ErrInvalidArgument
	}
	real, err := s.Resolve(path)
	if err != nil {
		return Access{}, err
	}
	var body bytes.Buffer
	var capture io.Writer
	if action == "trust" {
		capture = &body
	}
	file, err := fileForTrust(ctx, real, capture)
	if err != nil {
		return Access{}, err
	}
	if action == "trust" {
		file.SDK = sdkEntry(body.String())
	}
	dir, retired, err := s.commitTrust(ctx, real, revision, action, file)
	if err != nil {
		return Access{}, err
	}
	s.publish(real)
	for _, ref := range retired {
		s.discardCredential(ctx, dir, ref)
	}
	return s.Access(ctx, real)
}

func (s *Store) commitTrust(ctx context.Context, real, revision, action string, file artifactRecord) (string, map[string]string, error) {
	s.storeMu.Lock()
	defer s.storeMu.Unlock()
	if err := ctx.Err(); err != nil {
		return "", nil, err
	}
	dir, key := s.storageOf(real)
	old, err := readArtifact(dir)
	if err != nil {
		return "", nil, err
	}
	same := file.File == old.File && file.Digest == old.Digest
	var retire map[string]string
	if action == "trust" {
		if revision != trustRevision(real, file, old) || (same && !old.Suspended) {
			return "", nil, ErrStaleTrust
		}
		if same {
			file = old
			file.Suspended = false
		} else {
			file.ID = rand.Text()
			retire = old.Credentials
		}
		file.Manual = true
		file.DocumentID = rand.Text()
	} else {
		if !same || !old.Manual || old.Suspended || old.Revision != revision {
			return "", nil, ErrStaleTrust
		}
		file = old
		switch action {
		case "untrust":
			// Keep the exact file's saved SDK choices and keys dormant.
			// Rotate the binding so old sessions can never resume.
			file.Suspended, file.Bridge, file.DocumentID = true, NotAsked, rand.Text()
		case "allow-bridge", "deny-bridge":
			if file.SDK {
				return "", nil, ErrInvalidArgument
			}
			file.Bridge = Refused
			if action == "allow-bridge" {
				file.Bridge = Allowed
			}
		default:
			return "", nil, fmt.Errorf("%w: unknown trust decision", ErrInvalidArgument)
		}
	}
	file.Revision = rand.Text()
	if err := s.installArtifact(dir, key, file); err != nil {
		return "", nil, err
	}
	return dir, retire, nil
}

// A page approved by the user cannot borrow an owner's bridge or an old
// path-wide answer. Recheck the edition for storage, fetch and commands.
func (s *Store) checkManualBridge(ctx context.Context, a *Access) error {
	if s.o.StorageRoot == "" {
		return nil
	}
	doc, err := s.trustRecord(a.Path)
	if err != nil {
		return err
	}
	if !doc.Manual {
		return nil
	}
	if doc.Suspended || doc.SDK || doc.Bridge != Allowed {
		return ErrRefused
	}
	_, live, err := s.verifiedArtifact(ctx, a.Path, doc.DocumentID, nil)
	if err != nil || live.Revision != doc.Revision {
		return ErrRefused
	}
	current, err := s.trustRecord(a.Path)
	if err != nil || current.Revision != doc.Revision {
		return ErrRefused
	}
	a.Owner, a.Consent = "", Allowed
	return nil
}
