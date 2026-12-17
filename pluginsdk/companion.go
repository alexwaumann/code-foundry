package pluginsdk

import (
	"context"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A companion is an ordinary user terminal linked to one surface instance
// and task. None of these operations exposes a terminal ID, input or output. A
// CompanionOp is the name of the page operation that does the same.
type CompanionOp string

const (
	CompanionStatus CompanionOp = "companion.status"
	CompanionOpen   CompanionOp = "companion.open"
	CompanionFocus  CompanionOp = "companion.focus"
	CompanionDetach CompanionOp = "companion.detach"

	// MethodSurfaceCompanion (plugin → host request): CompanionParams → pageapi.CompanionState.
	MethodSurfaceCompanion = "surface/companion"
)

// Valid reports whether op names a supported operation.
func (op CompanionOp) Valid() bool {
	switch op {
	case CompanionStatus, CompanionOpen, CompanionFocus, CompanionDetach:
		return true
	}
	return false
}

type CompanionParams struct {
	Instance string      `json:"instance"`
	Op       CompanionOp `json:"op"`
	Task     string      `json:"task"`
}

// Companion operates on a task of an open surface. Use the instance from
// SurfaceOpen. Open creates or focuses the tab. Focus never creates one. Detach keeps it alive.
func (h *Host) Companion(ctx context.Context, instance string, op CompanionOp, task string) (pageapi.CompanionState, error) {
	var state pageapi.CompanionState
	err := h.conn.Call(ctx, MethodSurfaceCompanion, CompanionParams{Instance: instance, Op: op, Task: task}, &state)
	return state, err
}
