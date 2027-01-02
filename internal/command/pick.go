package command

import "fmt"

// PickKind is what an arg names when the palette can pick it where nothing in front names it
// (ArgSpec.Pick): a project, a workspace. The window offers the command as "Title…", picks one of
// its own lists, and runs the command with the one picked in the arg's context field, so that
// the command goes on as it does with that one in front. Registry.Availability says which of them
// the command can take. A kind is a name that the window knows how to pick: a new one is a file
// here with its constant and a file of the window's with its pick, and nothing else changes.
type PickKind string

// valuePicks are the kinds whose pick is only the arg's value: no page stands for one of them, so
// nothing in front names one, and the command runs in the palette's own context with the one
// picked (an undo). Such an arg has no context. A kind's file adds it here.
var valuePicks = map[PickKind]bool{}

// Availability is whether a command is available in a context, and why not.
type Availability struct {
	Available bool
	// Reason is why not, as Invoke's refusal says it; "" when it is available, or when the
	// command gives no reason.
	Reason string
}

// Availability says whether the command called name is available in each of contexts, as List
// and Invoke decide it (When, WhyUnavailable): the palette's pick asks it when it opens, with each
// thing that it offers in the context. When and WhyUnavailable are pure functions of the context
// over what the stores hold, so this reads no folder and runs no git.
func (r *Registry) Availability(name string, contexts []Context) ([]Availability, error) {
	ember := r.ember()
	r.mu.RLock()
	c, ok := r.cmds[name]
	r.mu.RUnlock()
	out := make([]Availability, len(contexts))
	for i, uctx := range contexts {
		if !ok || !r.mayRunWith(c.Internal, uctx, ember) {
			return nil, fmt.Errorf("%w: %q", ErrUnknownCommand, name)
		}
		if c.Available(uctx) {
			out[i].Available = true
		} else if c.WhyUnavailable != nil {
			out[i].Reason = c.WhyUnavailable(uctx)
		}
	}
	return out, nil
}
