package page

import (
	"context"
	"crypto/rand"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/alexwaumann/code-foundry/internal/pagestorage"
	"github.com/alexwaumann/code-foundry/internal/proxyfetch"
)

// CredentialStore is private to the daemon. Its service is separate from
// installed plugins, even if a plugin claims an identical account name.
type CredentialStore interface {
	Get(ctx context.Context, owner, ref string) (string, bool, error)
	Set(ctx context.Context, owner, ref, value string) error
	Delete(ctx context.Context, owner, ref string) error
}

type ArtifactCredentialRequest struct {
	ArtifactDocument
	Key, Revision, ServiceOrigin string
	FetchURL                     *string
	Value                        *string
	Remove                       bool
}

type CredentialStatus struct {
	ServiceOrigin  string
	Response       proxyfetch.ServiceResult
	Saved          bool
	Revision       string
	MaxBytes       int
	CleanupPending bool
}

const markerPrefix = "credential-"

// keychainFile names, in a page's storage directory, the owner of its Keychain items when that is
// not the directory's name: the name the directory had when they were saved, before the update to
// 1.0.0 moved the page (internal/upgrade). Items are never renamed, so the directory keeps the name.
const keychainFile = "keychain"

// keychainOwner is the owner under which the Keychain items of the page with storage dir are kept.
func keychainOwner(dir string) string {
	if b, err := os.ReadFile(filepath.Join(dir, keychainFile)); err == nil && storageName.Match(b) {
		return string(b)
	}
	return filepath.Base(dir)
}

// storageName is the name of a page's storage directory (storageDir).
var storageName = regexp.MustCompile(`^[0-9a-f]{32}$`)

var credentialKey = regexp.MustCompile(`^[A-Za-z0-9._-]{1,128}$`)
var credentialRef = regexp.MustCompile(`^[0-9a-f]{64}$`)

// ArtifactCredential checks, saves, removes or uses a service credential.
// Never rely on a path or thread owner alone. Users can still remove keys
// in the page's Trust panel after an edit drops the SDK.
func (s *Store) ArtifactCredential(ctx context.Context, q ArtifactCredentialRequest) (CredentialStatus, error) {
	if !credentialKey.MatchString(q.Key) || (q.Value != nil && (q.Remove || len(*q.Value) == 0 || len(*q.Value) > s.o.CredentialMaxBytes || !utf8.ValidString(*q.Value))) {
		return CredentialStatus{}, ErrInvalidArgument
	}
	if (q.ServiceOrigin != "" && (q.Remove || !proxyfetch.ValidOrigin(q.ServiceOrigin) || q.Value != nil && !proxyfetch.ValidBearer(*q.Value))) ||
		(q.FetchURL != nil && (q.Remove || q.Value != nil || q.ServiceOrigin != "")) {
		return CredentialStatus{}, ErrInvalidArgument
	}
	if s.o.Credentials == nil || q.DocumentID == "" || q.ArtifactID == "" || s.o.StorageRoot == "" {
		return CredentialStatus{}, ErrRefused
	}
	real, err := s.Resolve(q.Path)
	if err != nil || real != q.Path {
		return CredentialStatus{}, ErrRefused
	}
	if q.FetchURL != nil {
		return s.fetchCredential(ctx, q)
	}
	s.sweepMu.RLock()
	defer s.sweepMu.RUnlock()
	ed, err := s.edition(ctx, real, q.DocumentID)
	if err != nil {
		return CredentialStatus{}, err
	}
	dir, doc := ed.dir, ed.artifactRecord
	if doc.ID != q.ArtifactID || (!q.Remove && !ed.sdk) {
		return CredentialStatus{}, ErrRefused
	}
	old := doc.Credentials[q.Key]
	if q.Value == nil && !q.Remove {
		return CredentialStatus{ServiceOrigin: doc.service(q.Key), Saved: old != "", Revision: doc.Revision, MaxBytes: s.o.CredentialMaxBytes}, nil
	}
	if q.Revision != doc.Revision || (q.Remove && old == "") {
		return CredentialStatus{}, ErrStaleTrust
	}
	// Every replacement uses a fresh immutable item. A losing edit can
	// discard only its own write, never another window's winning value.
	ref := ""
	if q.Value != nil {
		if old == "" && len(doc.Credentials) >= 64 {
			return CredentialStatus{}, ErrInvalidArgument
		}
		ref = contentDigest(doc.ID + ":" + rand.Text())
		// The first thing kept for a page in a pages directory.
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return CredentialStatus{}, err
		}
		if err := pagestorage.WriteAtomic(filepath.Join(dir, markerPrefix+ref), nil); err != nil {
			return CredentialStatus{}, err
		}
		if err := s.o.Credentials.Set(ctx, keychainOwner(dir), ref, *q.Value); err != nil {
			s.discardCredential(ctx, dir, ref)
			return CredentialStatus{}, errors.New("could not save artifact credential")
		}
	}
	doc.Revision = rand.Text()
	if doc.Credentials == nil {
		doc.Credentials = make(map[string]string)
	}
	if q.Remove {
		delete(doc.Credentials, q.Key)
	} else {
		doc.Credentials[q.Key] = ref
	}
	delete(doc.Services, q.Key)
	if q.ServiceOrigin != "" {
		if doc.Services == nil {
			doc.Services = make(map[string]artifactService)
		}
		doc.Services[q.Key] = artifactService{Ref: ref, Origin: q.ServiceOrigin}
	}
	if err := s.commitCredential(ctx, real, dir, q, doc); err != nil {
		if ref != "" {
			s.discardCredential(ctx, dir, ref)
		}
		return CredentialStatus{}, err
	}
	s.publish(real)
	pending := old != "" && !s.discardCredential(ctx, dir, old)
	return CredentialStatus{ServiceOrigin: doc.service(q.Key), Saved: ref != "", Revision: doc.Revision, MaxBytes: s.o.CredentialMaxBytes, CleanupPending: pending}, nil
}

func (doc artifactRecord) service(key string) string {
	grant := doc.Services[key]
	if grant.Ref == "" || doc.Credentials[key] != grant.Ref {
		return ""
	}
	return grant.Origin
}

func (s *Store) fetchCredential(ctx context.Context, q ArtifactCredentialRequest) (CredentialStatus, error) {
	verify := func(ctx context.Context) (string, artifactService, error) {
		doc, err := s.edition(ctx, q.Path, q.DocumentID)
		if err != nil || doc.ID != q.ArtifactID || !doc.sdk || !proxyfetch.ValidTarget(doc.service(q.Key), *q.FetchURL) {
			return "", artifactService{}, ErrRefused
		}
		return doc.dir, doc.Services[q.Key], nil
	}
	dir, grant, err := verify(ctx)
	if err != nil || s.o.Services == nil {
		return CredentialStatus{}, ErrRefused
	}
	current := func(ctx context.Context) bool {
		d, g, err := verify(ctx)
		return err == nil && d == dir && g == grant
	}
	response, err := s.o.Services.BearerJSON(ctx, "artifact:"+q.ArtifactID, grant.Origin, *q.FetchURL, func(ctx context.Context) (string, error) {
		value, ok, err := s.o.Credentials.Get(ctx, keychainOwner(dir), grant.Ref)
		if err != nil || !ok || !current(ctx) {
			return "", ErrRefused
		}
		return value, nil
	})
	if err != nil {
		return CredentialStatus{}, errors.New("authenticated request failed")
	}
	if !current(ctx) {
		return CredentialStatus{}, ErrRefused
	}
	return CredentialStatus{Response: response}, nil
}

func (s *Store) commitCredential(ctx context.Context, real, dir string, q ArtifactCredentialRequest, doc artifactRecord) error {
	s.storeMu.Lock()
	defer s.storeMu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	at, key, current, err := s.record(ctx, real)
	if err != nil {
		return err
	}
	if at != dir || !current.trusted() || current.ID != q.ArtifactID || current.Revision != q.Revision {
		return ErrStaleTrust
	}
	return s.saveArtifact(dir, key, doc)
}

// A marker is written before Set. Only references in the artifact record are
// live. Keep the marker if deletion fails so startup can retry.
func (s *Store) discardCredential(ctx context.Context, dir, ref string) bool {
	if s.o.Credentials == nil || !credentialRef.MatchString(ref) {
		return false
	}
	cleanup, stop := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer stop()
	if err := s.o.Credentials.Delete(cleanup, keychainOwner(dir), ref); err != nil {
		s.o.Log.Warn("artifact Keychain cleanup pending")
		return false
	}
	err := os.Remove(filepath.Join(dir, markerPrefix+ref))
	return err == nil || errors.Is(err, os.ErrNotExist)
}

// Sweep runs once during startup, before any credential editors are active.
// Collect interrupted writes, superseded items and expired artifacts.
func (s *Store) sweepCredentials(ctx context.Context, dir string, keep bool) bool {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return false
	}
	var live map[string]bool
	ok := true
	for _, entry := range entries {
		ref, marked := strings.CutPrefix(entry.Name(), markerPrefix)
		if !marked || !credentialRef.MatchString(ref) {
			continue
		}
		if keep && live == nil {
			doc, err := readArtifact(dir)
			if err != nil {
				return false
			}
			live = make(map[string]bool, len(doc.Credentials))
			for _, item := range doc.Credentials {
				live[item] = true
			}
		}
		if !live[ref] && !s.discardCredential(ctx, dir, ref) {
			ok = false
		}
	}
	return ok
}
