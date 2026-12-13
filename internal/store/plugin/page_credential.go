package plugin

import (
	"context"
	"fmt"
	"unicode/utf8"

	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// PageCredentialRequest carries the same document binding as preferences.
// Only a native submission includes a value and the revision it replaces.
type PageCredentialRequest struct {
	Instance, Binding, Key  string
	Value                   *string
	ExpectedUpdatedAtMS     int64
	ExpectedSharingRevision string
}

// PageCredentialInfo is for the host. The SDK sees only a saved flag.
type PageCredentialInfo struct {
	Plugin                   string
	BackendAccess            bool
	Sharing, SharingRevision string
	UpdatedAtMS              int64
}

// PageCredential never reads a Keychain value. All views of the installation
// share a namespace. Model refreshes leave an open editor valid, but closing
// the surface or restarting the plugin invalidates its binding.
func (m *Manager) PageCredential(ctx context.Context, req PageCredentialRequest) (PageCredentialInfo, error) {
	if !secretKeyPattern.MatchString(req.Key) || (req.Value != nil && (*req.Value == "" || len(*req.Value) > MaxSecretBytes || !utf8.ValidString(*req.Value))) {
		return PageCredentialInfo{}, fmt.Errorf("%w: invalid credential key or value", ErrInvalidArgument)
	}
	in := m.surf.lookup(req.Instance)
	if in == nil || req.Binding == "" {
		return PageCredentialInfo{}, staleVersionError{}
	}
	release, err := m.secretOwners.acquire(ctx, in.plugin)
	if err != nil {
		return PageCredentialInfo{}, err
	}
	defer release()
	in.mu.Lock()
	page := in.page
	live := !in.hostRendered && len(in.watchers) > 0 && in.state.Phase == PhaseLive && page.session != "" && page.id() == req.Binding
	in.mu.Unlock()
	if !live {
		return PageCredentialInfo{}, staleVersionError{}
	}
	m.mu.Lock()
	e := m.entries[in.plugin]
	if m.closed || e == nil || !e.row.Enabled || e.state != StateRunning || e.actor == nil || e.actor.stopping() || e.actor.pageSession != page.session || e.manifest.UIVersion != pluginsdk.UIVersion {
		m.mu.Unlock()
		return PageCredentialInfo{}, staleVersionError{}
	}
	a := e.actor
	backend := !e.manifest.FrontendOnly() && a.permissions().Secrets
	m.mu.Unlock()
	if !a.pageCalls.allow(m.opts.Now(), 32) {
		return PageCredentialInfo{}, fmt.Errorf("%w: too many page calls", ErrFailedPrecondition)
	}
	at, _, err := secretUpdatedAt(ctx, m.opts.DB, in.plugin, req.Key)
	if err != nil {
		return PageCredentialInfo{}, err
	}
	sharing, revision, err := m.sharingNotice(ctx, in.plugin, req.Key)
	if err != nil {
		return PageCredentialInfo{}, err
	}
	info := PageCredentialInfo{Plugin: in.plugin, BackendAccess: backend, UpdatedAtMS: at, Sharing: sharing, SharingRevision: revision}
	if req.Value == nil {
		return info, nil
	}
	if req.ExpectedUpdatedAtMS != at || req.ExpectedSharingRevision != revision {
		return PageCredentialInfo{}, fmt.Errorf("%w: credential changed while the editor was open", ErrFailedPrecondition)
	}
	if err := m.writeSecretLocked(ctx, in.plugin, req.Key, *req.Value); err != nil {
		return PageCredentialInfo{}, err
	}
	a.hostLog("secret set in the credential editor: %s", req.Key)
	info.UpdatedAtMS, _, err = secretUpdatedAt(ctx, m.opts.DB, in.plugin, req.Key)
	return info, err
}
