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
	"regexp"
	"syscall"

	"github.com/alexwaumann/code-foundry/internal/pagestorage"
)

// The host keeps a page's trust beside, and outside, the page's own
// cf.storage. An owner, an old consent or opening the file is insufficient.
const artifactFile = "artifact.json"

type artifactService struct {
	Ref    string `json:"ref"`
	Origin string `json:"origin"`
}

// artifactRecord is the trust in one canonical path. It says nothing about
// the file's bytes, so no edit, replacement or deletion touches it. Records
// from before also name a file and its digest, which are ignored.
type artifactRecord struct {
	// ID is a public identifier, never a bearer credential.
	ID string `json:"id"`
	// Manual is the user's own trust. Otherwise a thread created the page.
	Manual bool `json:"manual,omitempty"`
	// Suspended is the user's revocation. Only the user lifts it.
	Suspended bool `json:"suspended,omitempty"`
	// Settled: this record is the whole decision. Without it, what the user answered
	// before trust was the only question still counts (olderTrust).
	Settled bool `json:"settled,omitempty"`
	// Ordinary: the page was created since no new self-contained pages are taken, so it is an
	// ordinary one, whatever its first line says. A record without it is of a page from before, or
	// one that the user trusted.
	Ordinary bool `json:"ordinary,omitempty"`
	// UpdateDismissed is the number of the contract (bridge.Contract) of which the user last said
	// that the page works as it is, although it was written for an earlier one. 0: never.
	UpdateDismissed int `json:"update_dismissed,omitempty"`
	// Bridge is that older answer for a page trusted by hand. It is only read.
	Bridge answer `json:"bridge,omitempty"`
	// Binding is part of every document ID and changes when the user trusts
	// the page again, so a view from before the revocation never resumes.
	Binding     string                     `json:"document_id,omitempty"`
	Revision    string                     `json:"revision,omitempty"`
	Services    map[string]artifactService `json:"services,omitempty"`
	Credentials map[string]string          `json:"credentials,omitempty"` // key to immutable Keychain item
}

func (r artifactRecord) trusted() bool { return r.ID != "" && !r.Suspended }

// edition is a trusted page with the bytes its file has now. DocumentID
// binds a view to them. It is empty when there is no document to serve, for
// a file that is too large or unreadable. The page is still trusted then.
type edition struct {
	artifactRecord
	dir, key   string
	documentID string
	sdk        bool
	body       []byte
}

func contentDigest(content string) string {
	sum := sha256.Sum256([]byte(content))
	return hex.EncodeToString(sum[:])
}

// openEntry opens a file that can be served as a document.
func openEntry(real string) (*os.File, error) {
	f, err := os.OpenFile(real, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	fi, err := f.Stat()
	switch {
	case err != nil:
	case !fi.Mode().IsRegular():
		err = ErrInvalidArgument
	case fi.Size() > MaxArtifactDocument:
		err = ErrArtifactTooLarge
	default:
		return f, nil
	}
	_ = f.Close()
	return nil, err
}

func checkEntry(real string) error {
	f, err := openEntry(real)
	if err == nil {
		_ = f.Close()
	}
	return err
}

// readEntry reads the file once. The document ID covers exactly these bytes,
// so a write in progress yields another edition and never a mixed one.
func readEntry(real string) ([]byte, error) {
	f, err := openEntry(real)
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	body, err := io.ReadAll(io.LimitReader(f, MaxArtifactDocument+1))
	if err == nil && len(body) > MaxArtifactDocument {
		err = ErrArtifactTooLarge
	}
	return body, err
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
	if err := json.Unmarshal(b, &doc); err != nil || doc.ID == "" {
		return artifactRecord{}, errors.New("invalid artifact record")
	}
	// Derive a stable value for older records without rewriting them.
	if doc.Revision == "" {
		doc.Revision = contentDigest("revision:" + doc.ID)
	}
	return doc, nil
}

// record is the trust in the page at real and where it is kept. Called with
// storeMu held.
func (s *Store) record(ctx context.Context, real string) (dir, key string, doc artifactRecord, err error) {
	dir, key = s.storageOf(real)
	if dir == "" {
		return "", "", doc, ErrUnverifiedArtifact
	}
	doc, err = readArtifact(dir)
	if err == nil && !doc.Settled && !doc.Suspended {
		doc, err = s.olderTrust(ctx, real, dir, key, doc)
	}
	return dir, key, doc, err
}

func (s *Store) trustRecord(ctx context.Context, real string) (artifactRecord, error) {
	s.storeMu.Lock()
	defer s.storeMu.Unlock()
	_, _, doc, err := s.record(ctx, real)
	return doc, err
}

// edition reads a trusted page. With a documentID it must still be that one,
// and ErrUnverifiedArtifact says the view has to load the page again.
func (s *Store) edition(ctx context.Context, real, documentID string) (edition, error) {
	if err := ctx.Err(); err != nil {
		return edition{}, err
	}
	s.storeMu.Lock()
	dir, key, doc, err := s.record(ctx, real)
	s.storeMu.Unlock()
	if err != nil {
		return edition{}, err
	}
	if !doc.trusted() {
		return edition{}, ErrUnverifiedArtifact
	}
	ed := edition{artifactRecord: doc, dir: dir, key: key}
	body, err := readEntry(real)
	switch {
	case err == nil:
		sum := sha256.Sum256(body)
		ed.body, ed.sdk = body, sdkEntry(body) && !doc.Ordinary
		ed.documentID = contentDigest("document:" + doc.ID + ":" + doc.Binding + ":" + hex.EncodeToString(sum[:]))
	case errors.Is(err, ErrArtifactTooLarge) && documentID != "":
		return edition{}, err
	}
	if documentID != "" && ed.documentID != documentID {
		return edition{}, ErrUnverifiedArtifact
	}
	return ed, nil
}

// RecordCreation trusts a page that a thread's agent created, or the app's
// own. A path with a decision keeps it: creating the file again neither
// replaces its identity nor lifts a revocation. A page that is new is an ordinary
// one (TakesSelfContained). Never call this from a show command, a page request or
// transcript replay.
func (s *Store) RecordCreation(ctx context.Context, path string) error {
	real, err := s.Resolve(path)
	if err != nil {
		return err
	}
	if s.o.StorageRoot == "" {
		return errors.New("page: no artifact storage")
	}
	created, err := s.recordCreation(ctx, real)
	if err != nil {
		return fmt.Errorf("page: record artifact %s: %w", real, err)
	}
	if created {
		s.publish(real)
	}
	return nil
}

func (s *Store) recordCreation(ctx context.Context, real string) (bool, error) {
	s.storeMu.Lock()
	defer s.storeMu.Unlock()
	if err := ctx.Err(); err != nil {
		return false, err
	}
	dir, key, doc, err := s.record(ctx, real)
	if err != nil {
		return false, err
	}
	if doc.ID == "" {
		doc = artifactRecord{ID: rand.Text(), Settled: true, Ordinary: true, Binding: rand.Text(), Revision: rand.Text()}
		return true, s.saveArtifact(dir, key, doc)
	}
	// A page in a thread's own pages directory is trusted by its place, without a record. A new
	// one gets one that says the same, and that it is new.
	known, err := s.known(ctx, real, dir, doc)
	if err != nil || known {
		return false, err
	}
	doc.Settled, doc.Ordinary = true, true
	return false, s.saveArtifact(dir, key, doc)
}

// known says whether anything was decided or recorded of the page at real before now: a record, an
// answer of the user or a thread that showed or wrote it. doc is what record gave. Called with
// storeMu held.
func (s *Store) known(ctx context.Context, real, dir string, doc artifactRecord) (bool, error) {
	kept, err := readArtifact(dir)
	if err != nil || kept.ID != "" || doc.Manual || doc.Suspended {
		return true, err
	}
	if said, err := s.olderAnswer(ctx, real); err != nil || said != unanswered {
		return true, err
	}
	claims, err := s.claims(ctx, real)
	return len(claims) > 0, err
}

// TakesSelfContained says whether the page at path may be a self-contained one (SelfContained).
// Those that existed when Code Foundry stopped taking new ones may, and so may one that the user
// trusted by hand, which may come from another Mac. Every other page is an ordinary one.
func (s *Store) TakesSelfContained(ctx context.Context, path string) (bool, error) {
	real, err := s.Resolve(path)
	if err != nil {
		return false, err
	}
	s.storeMu.Lock()
	defer s.storeMu.Unlock()
	dir, _, doc, err := s.record(ctx, real)
	if err != nil || doc.Ordinary {
		return false, err
	}
	return s.known(ctx, real, dir, doc)
}

// An SDK document is self-contained. No new ones are taken (TakesSelfContained). Don't change the renderer for HTML that
// depends on preview-relative assets or the bridge's script.
func sdkEntry(content []byte) bool { return selfContained.Match(content) }

// selfContained starts a page that runs outside the preview, with the number of the contract
// (bridge.Contract) that it is written for. One without a number is from before there was one.
var selfContained = regexp.MustCompile(`^\x{FEFF}?[ \t\r\n]*<!-- cf:artifact(?: v(\d+))? -->`)

// SelfContained says whether a document is a page that runs outside the preview, and whether it
// is written for an earlier contract than today's.
func SelfContained(document string) (self, old bool) {
	m := selfContained.FindStringSubmatch(document)
	return m != nil, m != nil && m[1] == ""
}

func writeArtifact(dir string, doc artifactRecord) error {
	b, err := json.Marshal(doc)
	if err != nil {
		return err
	}
	return pagestorage.WriteAtomic(filepath.Join(dir, artifactFile), b)
}
