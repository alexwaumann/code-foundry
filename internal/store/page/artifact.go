package page

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"

	"github.com/alexwaumann/code-foundry/internal/pagestorage"
)

// The host keeps creation evidence beside, and outside, the page's own
// cf.storage. An owner, a path, an old consent or a directory name is
// insufficient. The ID is a public identifier, never a bearer credential.
const artifactFile = "artifact.json"

type artifactService struct {
	Ref    string `json:"ref"`
	Origin string `json:"origin"`
}

type artifactRecord struct {
	Manual      bool                       `json:"manual,omitempty"`
	Suspended   bool                       `json:"suspended,omitempty"`
	Bridge      Consent                    `json:"bridge,omitempty"`
	Services    map[string]artifactService `json:"services,omitempty"`
	ID          string                     `json:"id"`
	File        string                     `json:"file"`
	Digest      string                     `json:"digest"`
	Size        int64                      `json:"size"`
	DocumentID  string                     `json:"document_id,omitempty"`
	SDK         bool                       `json:"sdk,omitempty"`
	Revision    string                     `json:"revision,omitempty"`
	Decisions   map[string]bool            `json:"decisions,omitempty"`
	Credentials map[string]string          `json:"credentials,omitempty"` // key to immutable Keychain item
}

func contentDigest(content string) string {
	sum := sha256.Sum256([]byte(content))
	return hex.EncodeToString(sum[:])
}

// Identify the same regular file and bytes. A replacement with identical
// contents is still a different document. Validate an open descriptor and
// check its name again after reading to reject a concurrent replacement.
func fingerprint(ctx context.Context, real string, size int64, capture io.Writer) (artifactRecord, error) {
	if err := ctx.Err(); err != nil {
		return artifactRecord{}, err
	}
	f, err := os.OpenFile(real, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return artifactRecord{}, err
	}
	defer func() { _ = f.Close() }()
	fi, err := f.Stat()
	if err != nil {
		return artifactRecord{}, err
	}
	sys, ok := fi.Sys().(*syscall.Stat_t)
	if !ok || !fi.Mode().IsRegular() || fi.Size() != size {
		return artifactRecord{}, ErrInvalidArgument
	}
	sum := sha256.New()
	var dst io.Writer = sum
	if capture != nil {
		dst = io.MultiWriter(sum, capture)
	}
	// An external replacement may be arbitrarily large. Read no more
	// than the observed size and stop if the caller has gone away.
	for left := fi.Size(); left > 0; {
		if err := ctx.Err(); err != nil {
			return artifactRecord{}, err
		}
		n, err := io.CopyN(dst, f, min(left, 256<<10))
		if err != nil {
			return artifactRecord{}, err
		}
		left -= n
	}
	after, err := os.Lstat(real)
	if err != nil {
		return artifactRecord{}, err
	}
	if !os.SameFile(fi, after) || after.Size() != fi.Size() || !after.ModTime().Equal(fi.ModTime()) {
		return artifactRecord{}, errors.New("page changed while checking its identity")
	}
	return artifactRecord{Size: size, File: fmt.Sprintf("%d:%d:%d:%d", sys.Dev, sys.Ino, sys.Birthtimespec.Sec, sys.Birthtimespec.Nsec), Digest: hex.EncodeToString(sum.Sum(nil))}, nil
}

func readArtifact(dir string) (artifactRecord, error) {
	var doc artifactRecord
	b, err := os.ReadFile(filepath.Join(dir, artifactFile))
	if errors.Is(err, os.ErrNotExist) {
		return doc, nil
	}
	if err != nil {
		return doc, err
	}
	if err := json.Unmarshal(b, &doc); err != nil || doc.ID == "" || doc.Digest == "" || doc.File == "" {
		return artifactRecord{}, errors.New("invalid artifact record")
	}
	// Derive stable IDs for older records without rewriting them on read.
	// Document identity stays independent of permission changes.
	if doc.DocumentID == "" {
		doc.DocumentID = contentDigest("document:" + doc.ID + ":" + doc.File + ":" + doc.Digest)
	}
	if doc.Revision == "" {
		doc.Revision = contentDigest(doc.ID + ":" + doc.File + ":" + doc.Digest)
	}
	return doc, nil
}

// GeneratedID returns an ID only for a verified revision. It deliberately
// ignores the thread ledger, whose entries can change after every show.
func (s *Store) GeneratedID(ctx context.Context, path string) string {
	if s.o.StorageRoot == "" {
		return ""
	}
	real, err := s.Resolve(path)
	if err != nil {
		return ""
	}
	_, doc, _ := s.verifiedArtifact(ctx, real, "", nil)
	if doc.Manual {
		return ""
	}
	return doc.ID
}

// Hash outside the shared storage lock. A writer must check the revision
// again under the lock before applying any changes.
func (s *Store) verifiedArtifact(ctx context.Context, real, documentID string, capture io.Writer) (string, artifactRecord, error) {
	s.storeMu.Lock()
	dir, _ := s.storageOf(real)
	s.storeMu.Unlock()
	if dir == "" {
		return "", artifactRecord{}, ErrUnverifiedArtifact
	}
	doc, err := readArtifact(dir)
	if err != nil {
		return "", artifactRecord{}, err
	}
	if doc.ID == "" || doc.Suspended || (documentID != "" && doc.DocumentID != documentID) {
		return "", artifactRecord{}, ErrUnverifiedArtifact
	}
	if capture != nil && doc.Size > MaxArtifactDocument {
		return "", artifactRecord{}, ErrArtifactTooLarge
	}
	got, err := fingerprint(ctx, real, doc.Size, capture)
	if err != nil || doc.File != got.File || doc.Digest != got.Digest {
		if ctx.Err() != nil {
			return "", artifactRecord{}, ctx.Err()
		}
		return "", artifactRecord{}, ErrUnverifiedArtifact
	}
	// An edit and a revert can leave identical bytes in the same file.
	// Check the generation again before delivering a captured document.
	// A permission-only edit leaves the document ID intact.
	if capture != nil {
		s.storeMu.Lock()
		current, err := readArtifact(dir)
		s.storeMu.Unlock()
		if err != nil {
			return "", artifactRecord{}, err
		}
		if current.Suspended || current.ID != doc.ID || current.DocumentID != doc.DocumentID {
			return "", artifactRecord{}, ErrUnverifiedArtifact
		}
		doc = current
	}
	return dir, doc, nil
}

// RecordGeneration accepts only an observed creation, or an edit of an
// identified artifact. For an edit the live tool must have seen the same
// ID at start and the same previous bytes. This also handles atomic saves.
// Never call this from a show command, a page request or transcript replay.
func (s *Store) RecordGeneration(ctx context.Context, path, priorID string, original *string, content string) error {
	real, err := s.Resolve(path)
	if err != nil {
		return err
	}
	if s.o.StorageRoot == "" {
		return errors.New("page: no artifact storage")
	}
	if err := s.recordGeneration(ctx, real, priorID, original, content); err != nil {
		return fmt.Errorf("page: record artifact %s: %w", real, err)
	}
	s.publish(real)
	return nil
}

func (s *Store) recordGeneration(ctx context.Context, real, priorID string, original *string, content string) error {
	doc, err := fingerprint(ctx, real, int64(len(content)), nil)
	if err != nil {
		return err
	}
	if doc.Digest != contentDigest(content) {
		return errors.New("the page does not match the write result")
	}
	var retire map[string]string
	var dir, keptAs string
	defer func() {
		for _, ref := range retire {
			s.discardCredential(ctx, dir, ref)
		}
	}()
	s.storeMu.Lock()
	defer s.storeMu.Unlock()
	dir, keptAs = s.storageOf(real)
	old, err := readArtifact(dir)
	if err != nil {
		return err
	}
	if original != nil && (old.Manual || priorID == "" || old.ID != priorID || old.Digest != contentDigest(*original)) {
		return errors.New("the previous artifact does not match")
	}
	// An SDK document is self-contained. Don't change the renderer for
	// existing HTML that depends on preview-relative assets or /cf/bridge.js.
	doc.SDK = sdkEntry(content)
	doc.DocumentID = rand.Text()
	doc.Revision = rand.Text()
	switch {
	case old.File == doc.File && old.Digest == doc.Digest:
		return nil
	case original != nil:
		doc.ID, doc.Decisions, doc.Credentials, doc.Services = old.ID, old.Decisions, old.Credentials, old.Services
	default:
		doc.ID = rand.Text()
	}
	if err := s.installArtifact(dir, keptAs, doc); err != nil {
		return err
	}
	if doc.ID != old.ID {
		retire = old.Credentials
	}
	return nil
}

func (s *Store) installArtifact(dir, keptAs string, doc artifactRecord) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	if err := pagestorage.WriteAtomic(filepath.Join(dir, pathFile), []byte(keptAs)); err != nil {
		return err
	}
	return s.saveArtifact(dir, doc)
}

func sdkEntry(content string) bool {
	return strings.HasPrefix(strings.TrimLeft(strings.TrimPrefix(content, "\ufeff"), " \t\r\n"), "<!-- cf:artifact -->")
}

func writeArtifact(dir string, doc artifactRecord) error {
	b, err := json.Marshal(doc)
	if err != nil {
		return err
	}
	return pagestorage.WriteAtomic(filepath.Join(dir, artifactFile), b)
}
