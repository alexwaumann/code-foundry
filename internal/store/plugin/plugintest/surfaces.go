package plugintest

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// Surfaces is an in-memory plugin.Surfaces for API tests: availability from Available,
// and each WatchSurface streams what the test sends with Push.
type Surfaces struct {
	mu sync.Mutex
	// Available maps "<plugin>/<surface>" to whether it is available (any context);
	// missing is unavailable with Why.
	Available map[string]bool
	Why       string
	// Unknown marks "<plugin>/<surface>" unavailable for now (a fact not known yet).
	Unknown map[string]bool
	// Refuse, when set, is WatchSurface's error for a ref that it is given, nil for none.
	Refuse func(plugin.SurfaceRef) error
	// Detached, when set, is Attachable's error for an instance and caller, nil for none.
	Detached func(instance string, window bool) error
	Backend  func(context.Context, string, pluginsdk.SurfaceRequest) (json.RawMessage, error)
	Call     func(context.Context, plugin.FrontendCall) (plugin.FrontendResult, error)
	// Mount is MountedPage; nil keeps every page mounted.
	Mount       func(plugin.FrontendCall) (context.Context, error)
	Prefetch    func(context.Context, plugin.DataCall) error
	Ahead       func(name, surface string) (*plugin.FrontendPage, error)
	Preferences func(string, string, *string) (string, error)
	Shared      func(string, string, *string) (string, error)
	Credential  func(context.Context, plugin.PageCredentialRequest) (plugin.PageCredentialInfo, error)
	Mounted     func(instance, binding string) (string, error)
	// Settle is SettlePageWatches; nil has no page's watches open.
	Settle     func(ctx context.Context, session string, began time.Time, action string) (uint64, error)
	PageErrors func(instance, binding string, version uint64, errs []plugin.PageError) error
	// ShotLog is what LogPageShot was given.
	ShotLog []string
	// ActErr, when set, is Act's error.
	ActErr error
	// SettleErr, when set, is DevSettle's error.
	SettleErr error
	settles   []string
	acts      []plugin.ActRequest
	watches   []chan plugin.SurfaceUpdate
	refs      []plugin.SurfaceRef
}

var _ plugin.Surfaces = (*Surfaces)(nil)

// NewSurfaces returns an empty fake.
func NewSurfaces() *Surfaces { return &Surfaces{Available: map[string]bool{}} }

// SurfaceAvailable implements plugin.Surfaces.
func (s *Surfaces) SurfaceAvailable(p, surface string, _ command.Context) plugin.Availability {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.Available[p+"/"+surface] {
		return plugin.Availability{Available: true}
	}
	return plugin.Availability{Unknown: s.Unknown[p+"/"+surface], Reason: s.Why}
}

func (s *Surfaces) OpenPluginTab(context.Context, plugin.SurfaceRef, plugin.Placement) (plugin.ShowResult, error) {
	return plugin.ShowResult{}, plugin.ErrUnavailable
}

// Attachable implements plugin.Surfaces.
func (s *Surfaces) Attachable(instance string, window bool) error {
	if s.Detached != nil {
		return s.Detached(instance, window)
	}
	return nil
}

// WatchSurface implements plugin.Surfaces: the instance key is
// <plugin>/<surface>/thread:<thread id>; updates come from Push.
func (s *Surfaces) WatchSurface(ctx context.Context, ref plugin.SurfaceRef) (string, <-chan plugin.SurfaceUpdate, error) {
	s.mu.Lock()
	if s.Refuse != nil {
		if err := s.Refuse(ref); err != nil {
			s.mu.Unlock()
			return "", nil, err
		}
	}
	if !s.Available[ref.Plugin+"/"+ref.Surface] && ref.Instance == "" {
		s.mu.Unlock()
		return "", nil, fmt.Errorf("%w: %s", plugin.ErrFailedPrecondition, s.Why)
	}
	in := make(chan plugin.SurfaceUpdate, 16)
	s.watches = append(s.watches, in)
	s.refs = append(s.refs, ref)
	s.mu.Unlock()
	out := make(chan plugin.SurfaceUpdate)
	go func() {
		defer close(out)
		for {
			select {
			case <-ctx.Done():
				return
			case u := <-in:
				select {
				case out <- u:
				case <-ctx.Done():
					return
				}
			}
		}
	}()
	key := ref.Instance
	if key == "" {
		key = plugin.InstanceKey(ref.Plugin, ref.Surface, "thread:"+ref.Context.ActiveThreadID)
	}
	return key, out, nil
}

// Push sends u to every watch so far.
func (s *Surfaces) Push(u plugin.SurfaceUpdate) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, w := range s.watches {
		w <- u
	}
}

// Watches returns how many WatchSurface calls there were.
func (s *Surfaces) Watches() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.watches)
}

// Refs returns the WatchSurface refs.
func (s *Surfaces) Refs() []plugin.SurfaceRef {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]plugin.SurfaceRef(nil), s.refs...)
}

// Act implements plugin.Surfaces: it records req and answers version req.Version (1 for
// 0) or ActErr.
func (s *Surfaces) Act(_ context.Context, req plugin.ActRequest) (uint64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.acts = append(s.acts, req)
	if s.ActErr != nil {
		return 0, s.ActErr
	}
	return max(req.Version, 1), nil
}

// Acts returns the recorded Act calls.
func (s *Surfaces) Acts() []plugin.ActRequest {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]plugin.ActRequest(nil), s.acts...)
}

// DevSettle implements plugin.Surfaces: it records the plugin and answers SettleErr.
func (s *Surfaces) DevSettle(_ context.Context, name string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.settles = append(s.settles, name)
	return s.SettleErr
}

// Settles returns the plugins DevSettle was called for.
func (s *Surfaces) Settles() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.settles...)
}

// PageCredential implements plugin.Surfaces.
func (s *Surfaces) PageCredential(ctx context.Context, req plugin.PageCredentialRequest) (plugin.PageCredentialInfo, error) {
	if s.Credential == nil {
		return plugin.PageCredentialInfo{}, plugin.ErrFailedPrecondition
	}
	return s.Credential(ctx, req)
}

// PagePlugin implements plugin.Surfaces.
func (s *Surfaces) PagePlugin(instance, binding string) (string, error) {
	if s.Mounted == nil {
		return "", plugin.ErrFailedPrecondition
	}
	return s.Mounted(instance, binding)
}

// PagePreferences implements plugin.Surfaces.
func (s *Surfaces) PagePreferences(instance, id string, state *string) (string, error) {
	if s.Preferences == nil {
		return "", plugin.ErrFailedPrecondition
	}
	return s.Preferences(instance, id, state)
}

// ReportPageErrors implements plugin.Surfaces.
func (s *Surfaces) ReportPageErrors(instance, binding string, version uint64, errs []plugin.PageError) error {
	if s.PageErrors == nil {
		return plugin.ErrFailedPrecondition
	}
	return s.PageErrors(instance, binding, version, errs)
}

// LogPageShot implements plugin.Surfaces.
func (s *Surfaces) LogPageShot(plugin, surface, why string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.ShotLog = append(s.ShotLog, plugin+"/"+surface+": "+why)
}

// SharedPreferences implements plugin.Surfaces.
func (s *Surfaces) SharedPreferences(instance, id string, patch *string) (string, error) {
	if s.Shared == nil {
		return "", plugin.ErrFailedPrecondition
	}
	return s.Shared(instance, id, patch)
}

// WatchFrontendResources implements plugin.Surfaces. No page of the fake watches several.
func (s *Surfaces) WatchFrontendResources(context.Context, plugin.FrontendCall, string) (*plugin.PageWatches, error) {
	return nil, plugin.ErrFailedPrecondition
}

// ChangePageWatches implements plugin.Surfaces.
func (s *Surfaces) ChangePageWatches(string, []plugin.PageWatch, []uint64) error {
	return plugin.ErrNotFound
}

// SettlePageWatches implements plugin.Surfaces: Settle, or no page's watches are open.
func (s *Surfaces) SettlePageWatches(ctx context.Context, session string, began time.Time, action string) (uint64, error) {
	if s.Settle == nil {
		return 0, plugin.ErrNotFound
	}
	return s.Settle(ctx, session, began, action)
}

func (s *Surfaces) RequestPageBackend(ctx context.Context, binding string, req pluginsdk.SurfaceRequest) (json.RawMessage, error) {
	if s.Backend == nil {
		return nil, plugin.ErrFailedPrecondition
	}
	return s.Backend(ctx, binding, req)
}

// PrefetchData implements plugin.Surfaces.
func (s *Surfaces) PrefetchData(ctx context.Context, c plugin.DataCall) error {
	if s.Prefetch == nil {
		return plugin.ErrFailedPrecondition
	}
	return s.Prefetch(ctx, c)
}

// PackageAhead implements plugin.Surfaces: Ahead, or no package.
func (s *Surfaces) PackageAhead(name, surface string) (*plugin.FrontendPage, error) {
	if s.Ahead == nil {
		return nil, plugin.ErrFailedPrecondition
	}
	return s.Ahead(name, surface)
}

// MountedPage implements plugin.Surfaces: Mount, or every page mounted for good.
func (s *Surfaces) MountedPage(req plugin.FrontendCall) (context.Context, error) {
	if s.Mount != nil {
		return s.Mount(req)
	}
	return context.Background(), nil
}

// CallFrontend implements plugin.Surfaces.
func (s *Surfaces) CallFrontend(ctx context.Context, req plugin.FrontendCall) (plugin.FrontendResult, error) {
	if s.Call == nil {
		return plugin.FrontendResult{}, plugin.ErrFailedPrecondition
	}
	return s.Call(ctx, req)
}
