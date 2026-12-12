package pluginsdk

import "context"

// A companion is an ordinary user terminal linked to one surface instance
// and task. None of these operations exposes a terminal ID, input or output.
type CompanionOp string

const (
	CompanionStatus CompanionOp = "companion.status"
	CompanionOpen   CompanionOp = "companion.open"
	CompanionFocus  CompanionOp = "companion.focus"
	CompanionDetach CompanionOp = "companion.detach"

	MethodSurfaceCompanion = "surface/companion"
	CompanionCapability    = "surface.companion.v1"
)

// Valid reports whether op names a supported, separately granted operation.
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

// CompanionState describes the link. State is "missing", "open" or "hidden"
// (put away with a thread). Retained means the tab stays when its thread closes.
type CompanionState struct {
	State    string `json:"state"`
	Retained bool   `json:"retained"`
}

// Companion operates on a task of an open surface. Use the instance from
// SurfaceOpen. Declare the exact operation in permissions.commands. Open
// creates or focuses the tab. Focus never creates one. Detach keeps it alive.
func (h *Host) Companion(ctx context.Context, instance string, op CompanionOp, task string) (CompanionState, error) {
	var state CompanionState
	err := h.conn.Call(ctx, MethodSurfaceCompanion, CompanionParams{Instance: instance, Op: op, Task: task}, &state)
	return state, err
}
