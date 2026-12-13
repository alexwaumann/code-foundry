package plugin

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"unicode/utf8"

	"github.com/alexwaumann/code-foundry/internal/store/plugin/registry"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

func init() { hostCapabilities = append(hostCapabilities, pluginsdk.SecretSharingCapability) }

func (a *actor) requestSecretAccess(ctx context.Context, raw json.RawMessage) (any, error) {
	p, err := decodeParams[pluginsdk.SecretAccessParams](pluginsdk.MethodSecretRequestAccess, raw)
	if err != nil {
		return nil, err
	}
	return a.sharedSecret(ctx, p, "", true)
}

func (a *actor) getSharedSecret(ctx context.Context, raw json.RawMessage) (any, error) {
	p, err := decodeParams[pluginsdk.SharedSecretParams](pluginsdk.MethodSecretGetShared, raw)
	if err != nil {
		return nil, err
	}
	return a.sharedSecret(ctx, pluginsdk.SecretAccessParams{Owner: p.Owner, Key: p.Key, Access: pluginsdk.SecretRead}, "", false)
}

func (a *actor) replaceSharedSecret(ctx context.Context, raw json.RawMessage) (any, error) {
	p, err := decodeParams[pluginsdk.SharedSecretParams](pluginsdk.MethodSecretReplaceShared, raw)
	if err != nil {
		return nil, pluginsdk.NewError(pluginsdk.CodeInvalidParams, "invalid replacement")
	}
	if p.Value == "" || len(p.Value) > MaxSecretBytes || !utf8.ValidString(p.Value) {
		return nil, pluginsdk.NewError(pluginsdk.CodeInvalidParams, "expected 1 to %d UTF-8 bytes", MaxSecretBytes)
	}
	return a.sharedSecret(ctx, pluginsdk.SecretAccessParams{Owner: p.Owner, Key: p.Key, Access: pluginsdk.SecretReplace}, p.Value, false)
}

// The recipient is the connected actor. Use separate RPCs so a caller
// cannot send a write labelled as an approved read or vice versa.
func (a *actor) sharedSecret(ctx context.Context, p pluginsdk.SecretAccessParams, value string, request bool) (any, error) {
	if p.Owner == a.name || !registry.ValidName(p.Owner) || !secretKeyPattern.MatchString(p.Key) ||
		(p.Access != pluginsdk.SecretRead && p.Access != pluginsdk.SecretReplace) {
		return nil, pluginsdk.NewError(pluginsdk.CodeInvalidParams, "invalid credential request")
	}
	denied := pluginsdk.NewError(pluginsdk.CodePermissionDenied, "credential access unavailable. Review access in Settings → Plugins")
	unavailable := pluginsdk.NewError(pluginsdk.CodeUnavailable, "credential storage unavailable")
	m := a.m
	release, err := m.secretOwners.pair(ctx, p.Owner, a.name)
	if err != nil {
		return nil, unavailable
	}
	defer release()
	from, to, live := m.shareOrigins(p.Owner, a.name, a)
	if !live {
		return nil, denied
	}
	exists, err := hasSecret(ctx, m.opts.DB, p.Owner, p.Key)
	if err != nil {
		return nil, unavailable
	}
	if !exists {
		return nil, denied
	}
	s := savedShare{SecretShare: SecretShare{Owner: p.Owner, Key: p.Key, Recipient: a.name, Access: p.Access}, OwnerOrigin: from, RecipientOrigin: to}
	decision, created, err := m.shareDecision(ctx, s, request)
	if err != nil {
		return nil, unavailable
	}
	if created {
		m.sharesChanged(p.Owner)
	}
	if request {
		if decision == "" {
			return nil, denied
		}
		return pluginsdk.SecretAccessResult{Decision: decision}, nil
	}
	if decision != pluginsdk.SecretAllowed {
		return nil, denied
	}
	if p.Access == pluginsdk.SecretRead {
		v, found, err := m.readSecretLocked(ctx, p.Owner, p.Key)
		if err != nil {
			return nil, unavailable
		}
		return pluginsdk.SecretGetResult{Value: v, Found: found}, nil
	}
	if err := m.writeSecretLocked(ctx, p.Owner, p.Key, value); err != nil {
		return nil, unavailable
	}
	a.hostLog("replaced shared credential %s/%s", p.Owner, p.Key)
	return struct{}{}, nil
}

func (m *Manager) shareDecision(ctx context.Context, s savedShare, request bool) (pluginsdk.SecretDecision, bool, error) {
	m.shareMu.Lock()
	defer m.shareMu.Unlock()
	if err := ctx.Err(); err != nil {
		return "", false, err
	}
	rows, err := m.readShares()
	if err != nil {
		return "", false, err
	}
	count := 0
	for _, row := range rows {
		if row.Recipient != s.Recipient {
			continue
		}
		count++
		if row.Owner == s.Owner && row.Key == s.Key && row.Access == s.Access {
			if row.OwnerOrigin != s.OwnerOrigin || row.RecipientOrigin != s.RecipientOrigin {
				return "", false, nil
			}
			return row.Decision, false, nil
		}
	}
	// A backend cannot flood Settings with unbounded requests. Repeated
	// requests for a denied or revoked permission never create a new prompt.
	if !request || count >= 64 {
		return "", false, nil
	}
	s.ID, s.Decision = rand.Text(), pluginsdk.SecretPending
	if err := m.saveShares(append(rows, s)); err != nil {
		return "", false, err
	}
	return s.Decision, true, nil
}
