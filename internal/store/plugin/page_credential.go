package plugin

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"fmt"
	"unicode/utf8"

	"github.com/alexwaumann/code-foundry/internal/proxyfetch"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// PageCredentialRequest carries the same document binding as preferences.
// Only a native submission includes a value and the revision it replaces.
type PageCredentialRequest struct {
	Instance, Binding, Key  string
	ServiceOrigin           string
	FetchURL                *string
	Value                   *string
	ExpectedUpdatedAtMS     int64
	ExpectedSharingRevision string
}

// PageCredentialInfo is for the host. The SDK sees only status or the JSON response.
type PageCredentialInfo struct {
	Plugin, ServiceOrigin    string
	Response                 proxyfetch.ServiceResult
	BackendAccess            bool
	Sharing, SharingRevision string
	UpdatedAtMS              int64
}

// PageCredential does not retrieve a secret for a status check or edit.
// A service request uses its own saved destination, never editor input.
func (m *Manager) PageCredential(ctx context.Context, req PageCredentialRequest) (PageCredentialInfo, error) {
	if !secretKeyPattern.MatchString(req.Key) || (req.Value != nil && (*req.Value == "" || len(*req.Value) > MaxSecretBytes || !utf8.ValidString(*req.Value))) ||
		(req.ServiceOrigin != "" && (!proxyfetch.ValidOrigin(req.ServiceOrigin) || req.Value != nil && !proxyfetch.ValidBearer(*req.Value))) ||
		(req.FetchURL != nil && (req.ServiceOrigin != "" || req.Value != nil)) {
		return PageCredentialInfo{}, fmt.Errorf("%w: invalid credential request", ErrInvalidArgument)
	}
	slot, err := m.lockCredential(ctx, req)
	if err != nil {
		return PageCredentialInfo{}, err
	}
	if !slot.actor.pageCalls.allow(m.opts.Now(), 32) {
		slot.release()
		return PageCredentialInfo{}, fmt.Errorf("%w: too many page calls", ErrFailedPrecondition)
	}
	if req.FetchURL != nil {
		slot.release()
		return m.fetchCredential(ctx, req, slot)
	}
	defer slot.release()
	name := slot.actor.name
	at, _, err := secretUpdatedAt(ctx, m.opts.DB, name, req.Key)
	if err != nil {
		return PageCredentialInfo{}, err
	}
	sharing, revision, err := m.sharingNotice(ctx, name, req.Key)
	if err != nil {
		return PageCredentialInfo{}, err
	}
	info := PageCredentialInfo{Plugin: name, BackendAccess: slot.backend, UpdatedAtMS: at, Sharing: sharing, SharingRevision: revision, ServiceOrigin: slot.origin}
	if req.Value == nil {
		return info, nil
	}
	if req.ExpectedUpdatedAtMS != at || req.ExpectedSharingRevision != revision {
		return PageCredentialInfo{}, fmt.Errorf("%w: credential changed while the editor was open", ErrFailedPrecondition)
	}
	if err := m.writeSecretLocked(ctx, name, req.Key, *req.Value); err != nil {
		return PageCredentialInfo{}, err
	}
	if req.ServiceOrigin != "" {
		_, err = m.opts.DB.ExecContext(ctx, `INSERT INTO plugin_credential_services (plugin,key,source,origin,grant_id) VALUES (?,?,?,?,?)`, name, req.Key, slot.source, req.ServiceOrigin, rand.Text())
		if err != nil {
			return PageCredentialInfo{}, fmt.Errorf("%w: credential saved without service access", ErrFailedPrecondition)
		}
	}
	slot.actor.hostLog("secret set in the credential editor: %s", req.Key)
	info.ServiceOrigin = req.ServiceOrigin
	info.UpdatedAtMS, _, err = secretUpdatedAt(ctx, m.opts.DB, name, req.Key)
	return info, err
}

type credentialSlot struct {
	actor              *actor
	backend            bool
	source, origin, id string
	release            func()
}

// Hold the owner's slot only for local work. A model refresh leaves the
// document valid, but closing its surface or changing the actor does not.
func (m *Manager) lockCredential(ctx context.Context, req PageCredentialRequest) (*credentialSlot, error) {
	in := m.surf.lookup(req.Instance)
	if in == nil || req.Binding == "" {
		return nil, staleVersionError{}
	}
	release, err := m.secretOwners.acquire(ctx, in.plugin)
	if err != nil {
		return nil, err
	}
	keep := false
	defer func() {
		if !keep {
			release()
		}
	}()
	in.mu.Lock()
	page := in.page
	live := !in.hostRendered && len(in.watchers) > 0 && in.state.Phase == PhaseLive && page.session != "" && page.id() == req.Binding
	in.mu.Unlock()
	if !live {
		return nil, staleVersionError{}
	}
	m.mu.Lock()
	e := m.entries[in.plugin]
	if m.closed || e == nil || !e.row.Enabled || e.state != StateRunning || e.actor == nil || e.actor.stopping() || e.actor.pageSession != page.session || e.manifest.UIVersion != pluginsdk.UIVersion {
		m.mu.Unlock()
		return nil, staleVersionError{}
	}
	a := e.actor
	source := e.row.Origin
	backend := !e.manifest.FrontendOnly() && a.permissions().Secrets
	m.mu.Unlock()

	slot := &credentialSlot{actor: a, source: source, backend: backend, release: release}
	err = m.opts.DB.QueryRowContext(ctx, `SELECT origin,grant_id FROM plugin_credential_services WHERE plugin=? AND key=? AND source=?`, in.plugin, req.Key, source).Scan(&slot.origin, &slot.id)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	keep = true
	return slot, nil
}

func (m *Manager) forgetService(ctx context.Context, name, key string) error {
	_, err := m.opts.DB.ExecContext(ctx, `DELETE FROM plugin_credential_services WHERE plugin=? AND (key=? OR ?='')`, name, key, key)
	return err
}

func (m *Manager) fetchCredential(ctx context.Context, req PageCredentialRequest, grant *credentialSlot) (PageCredentialInfo, error) {
	if m.opts.Services == nil || grant.id == "" || !proxyfetch.ValidTarget(grant.origin, *req.FetchURL) {
		return PageCredentialInfo{}, fmt.Errorf("%w: no credential for this service", ErrFailedPrecondition)
	}
	check := func(ctx context.Context, read bool) (string, error) {
		slot, err := m.lockCredential(ctx, req)
		if err != nil {
			return "", err
		}
		defer slot.release()
		if slot.actor != grant.actor || slot.id != grant.id || slot.origin != grant.origin {
			return "", staleVersionError{}
		}
		if !read {
			return "", ctx.Err()
		}
		value, ok, err := m.readSecretLocked(ctx, slot.actor.name, req.Key)
		if err != nil || !ok {
			return "", ErrFailedPrecondition
		}
		return value, nil
	}
	response, err := m.opts.Services.BearerJSON(ctx, "plugin:"+grant.actor.name, grant.origin, *req.FetchURL, func(ctx context.Context) (string, error) { return check(ctx, true) })
	if err != nil {
		return PageCredentialInfo{}, fmt.Errorf("%w: authenticated request failed", ErrFailedPrecondition)
	}
	if _, err := check(ctx, false); err != nil {
		return PageCredentialInfo{}, err
	}
	return PageCredentialInfo{Response: response}, nil
}
