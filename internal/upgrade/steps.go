package upgrade

import "slices"

// all are the steps, in the order they run: a list for each version, the oldest version first. A
// home that skipped versions gets those of each in turn.
func all() []Step {
	return slices.Concat(
		to100, // to_1_0_0.go
	)
}
