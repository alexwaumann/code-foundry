package pluginsdk

import (
	"context"
	"strings"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A companion is an ordinary user terminal linked to one surface instance
// and task. None of these operations exposes a terminal ID, input or output. A
// CompanionOp does what the page operation companion.<op> does.
type CompanionOp string

const (
	CompanionStatus CompanionOp = "status"
	CompanionOpen   CompanionOp = "open"
	CompanionFocus  CompanionOp = "focus"
	CompanionDetach CompanionOp = "detach"

	// MethodSurfaceCompanion (plugin → host request): CompanionParams → pageapi.CompanionState.
	MethodSurfaceCompanion = "surface/companion"
)

func (CompanionOp) Values() []string {
	return []string{string(CompanionStatus), string(CompanionOpen), string(CompanionFocus), string(CompanionDetach)}
}

// Valid reports whether op names a supported operation.
func (op CompanionOp) Valid() bool { return known(op) }

// CompanionOperation is the op of the page operation named operation (companion.open: open).
func CompanionOperation(operation string) (CompanionOp, bool) {
	name, ok := strings.CutPrefix(operation, "companion.")
	op := CompanionOp(name)
	return op, ok && op.Valid()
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
