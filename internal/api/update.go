package api

import (
	"context"
	"errors"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/update"
)

// updateWatchBuffer is the per-client backlog of update events. Status events carry
// full state, so a client that drops some is resent the snapshot.
const updateWatchBuffer = 32

// Update is what app.status, app.update and app.restart do with the updater. It has no RPC:
// the window and the CLI read the status by name, and the event stream carries its changes and
// the relaunch and restart requests. Its errors carry the Connect code that a caller gets.
type Update struct {
	svc update.Service
	bus *bus.Bus
}

// NewUpdate returns the updater's methods over svc.
func NewUpdate(svc update.Service, b *bus.Bus) *Update {
	return &Update{svc: svc, bus: b}
}

// Status is the current status.
func (h *Update) Status() *v1.UpdateStatus { return updateStatusToProto(h.svc.Snapshot()) }

// Check asks GitHub for the latest release now and returns the resulting status. A newer
// release starts downloading at once; a failed check keeps the previous state and sets
// last_check_error. FailedPrecondition when updates are off.
func (h *Update) Check(ctx context.Context) (*v1.UpdateStatus, error) {
	st, err := h.svc.Check(ctx)
	if err != nil {
		return nil, updateError(err)
	}
	return updateStatusToProto(st), nil
}

// Download checks for the latest release, then starts downloading and staging the version that
// the check offers, and returns with state DOWNLOADING. FailedPrecondition unless the state
// after the check is AVAILABLE or FAILED.
func (h *Update) Download(ctx context.Context) (*v1.UpdateStatus, error) {
	st, err := h.svc.Download(ctx)
	if err != nil {
		return nil, updateError(err)
	}
	return updateStatusToProto(st), nil
}

// Install swaps a staged download into the app directory.
func (h *Update) Install(ctx context.Context) (*v1.UpdateStatus, error) {
	st, err := h.svc.Install(ctx)
	if err != nil {
		return nil, updateError(err)
	}
	return updateStatusToProto(st), nil
}

// Relaunch asks connected GUIs to relaunch (`app.restart --window`); the number told.
func (h *Update) Relaunch(context.Context) (int, error) {
	return h.svc.RequestRelaunch(), nil
}

// RequestRestart tells connected GUIs the daemon is about to restart (`app.restart`).
func (h *Update) RequestRestart(context.Context) (int, error) {
	return h.svc.RequestRestart(), nil
}

func updateError(err error) error {
	if errors.Is(err, update.ErrDisabled) || errors.Is(err, update.ErrNotAvailable) {
		return connect.NewError(connect.CodeFailedPrecondition, err)
	}
	if errors.Is(err, context.Canceled) {
		return connect.NewError(connect.CodeCanceled, err)
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return connect.NewError(connect.CodeDeadlineExceeded, err)
	}
	return connect.NewError(connect.CodeUnavailable, err)
}

var updateStates = map[update.State]v1.UpdateState{
	update.Idle:            v1.UpdateState_UPDATE_STATE_IDLE,
	update.Available:       v1.UpdateState_UPDATE_STATE_AVAILABLE,
	update.Downloading:     v1.UpdateState_UPDATE_STATE_DOWNLOADING,
	update.Downloaded:      v1.UpdateState_UPDATE_STATE_DOWNLOADED,
	update.Installed:       v1.UpdateState_UPDATE_STATE_INSTALLED,
	update.RestartRequired: v1.UpdateState_UPDATE_STATE_RESTART_REQUIRED,
	update.Failed:          v1.UpdateState_UPDATE_STATE_FAILED,
}

func updateStatusToProto(s update.Status) *v1.UpdateStatus {
	out := &v1.UpdateStatus{
		State:          updateStates[s.State],
		CurrentVersion: s.Current,
		Enabled:        s.Enabled,
		DisabledReason: s.DisabledReason,
		ReleaseRepo:    s.Repo,
		Channel:        string(s.Channel),
		Checking:       s.Checking,
		LastCheckError: s.LastCheckError,
		LatestVersion:  s.Latest,
		TargetVersion:  s.Target,
		NotesUrl:       s.NotesURL,
		Progress:       s.Progress,
		FailureReason:  s.FailureReason,
	}
	out.LastCheckedAt = timestamp(s.LastCheckedAt)
	return out
}

// ---- EventService source -------------------------------------------------------

// updateSource feeds EventService: the status as snapshot,
// then status changes and relaunch and restart requests.
type updateSource struct {
	svc update.Service
	bus *bus.Bus
}

func (updateSource) kind() v1.EventSource { return v1.EventSource_EVENT_SOURCE_UPDATE }

func updateWrap(e *v1.UpdateEvent) *v1.Event { return &v1.Event{Event: &v1.Event_Update{Update: e}} }

func updateStatusEvent(s update.Status) *v1.Event {
	return updateWrap(&v1.UpdateEvent{Event: &v1.UpdateEvent_Status{Status: updateStatusToProto(s)}})
}

// topics: the relaunch and restart requests are transient (see topic): their delivery
// count tells app.restart (with and without --window) whether a window is connected, and a resumed
// stream must never replay one.
func (s updateSource) topics() []topic {
	return []topic{
		busTopic(s.bus, updateWatchBuffer, func(e update.Event) *v1.Event { return updateStatusEvent(e.Status) }),
		transientTopic(s.bus, updateWatchBuffer, func(update.RelaunchRequested) *v1.Event {
			return updateWrap(&v1.UpdateEvent{Event: &v1.UpdateEvent_RelaunchRequested{RelaunchRequested: &v1.RelaunchRequested{}}})
		}),
		transientTopic(s.bus, updateWatchBuffer, func(update.RestartRequested) *v1.Event {
			return updateWrap(&v1.UpdateEvent{Event: &v1.UpdateEvent_RestartRequested{RestartRequested: &v1.RestartRequested{}}})
		}),
	}
}

func (s updateSource) snapshot(context.Context) []*v1.Event {
	return []*v1.Event{updateStatusEvent(s.svc.Snapshot())}
}
