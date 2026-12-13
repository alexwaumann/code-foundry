package plugintest

import (
	"encoding/json"
	"slices"
	"unicode/utf8"

	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// SharedSecret is an isolated fixture for a key owned by another plugin.
// Unset decisions are pending. Always use synthetic values.
type SharedSecret struct {
	Owner, Key, Value string
	Read, Replace     pluginsdk.SecretDecision
}

// SetSharedSecret simulates changing the user's decision or rotating a key.
// An empty value removes the fixture.
func (h *Host) SetSharedSecret(s SharedSecret) {
	h.record(func() {
		k := [2]string{s.Owner, s.Key}
		if s.Value == "" {
			delete(h.shared, k)
		} else {
			h.shared[k] = s
		}
	})
}

// SharedSecret returns the current fixture, including any replacement.
func (h *Host) SharedSecret(owner, key string) (SharedSecret, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	s, ok := h.shared[[2]string{owner, key}]
	return s, ok
}

func (h *Host) sharedSecret(method string, params json.RawMessage) (any, error) {
	if !slices.Contains(h.opts.Capabilities, pluginsdk.SecretSharingCapability) {
		return nil, pluginsdk.NewError(pluginsdk.CodeMethodNotFound, "shared secrets unavailable")
	}
	p, err := decode[pluginsdk.SharedSecretParams](params)
	if err != nil {
		return nil, err
	}
	if p.Owner == h.opts.Name || p.Owner == "" || p.Key == "" {
		return nil, pluginsdk.NewError(pluginsdk.CodeInvalidParams, "invalid credential request")
	}
	k := [2]string{p.Owner, p.Key}
	h.mu.Lock()
	defer h.mu.Unlock()
	s, ok := h.shared[k]
	if !ok || s.Value == "" {
		return nil, denied("shared credential")
	}
	switch method {
	case pluginsdk.MethodSecretRequestAccess:
		q, err := decode[pluginsdk.SecretAccessParams](params)
		if err != nil {
			return nil, err
		}
		d := s.Read
		switch q.Access {
		case pluginsdk.SecretReplace:
			d = s.Replace
		case pluginsdk.SecretRead:
		default:
			return nil, pluginsdk.NewError(pluginsdk.CodeInvalidParams, "invalid access")
		}
		if d == "" {
			d = pluginsdk.SecretPending
		}
		return pluginsdk.SecretAccessResult{Decision: d}, nil
	case pluginsdk.MethodSecretGetShared:
		if s.Read != pluginsdk.SecretAllowed {
			return nil, denied("shared read")
		}
		return pluginsdk.SecretGetResult{Value: s.Value, Found: true}, nil
	default:
		if s.Replace != pluginsdk.SecretAllowed {
			return nil, denied("shared replacement")
		}
		if p.Value == "" || len(p.Value) > 1800 || !utf8.ValidString(p.Value) {
			return nil, pluginsdk.NewError(pluginsdk.CodeInvalidParams, "invalid replacement")
		}
		s.Value = p.Value
		h.shared[k] = s
		close(h.changed)
		h.changed = make(chan struct{})
		return struct{}{}, nil
	}
}
