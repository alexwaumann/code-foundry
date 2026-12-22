package cleanup

import (
	"errors"
	"math"
	"slices"
)

// The states of the action head, in the model's order. Everything but keep deletes the
// atom; B, I, E and S are a span's begin, inside, end and only atom.
const (
	stateKeep = iota
	stateOpenerB
	stateOpenerI
	stateFillerS
	stateFillerB
	stateFillerI
	stateFillerE
	stateRestartS
	stateRestartB
	stateRestartI
	stateRestartE
	stateReparandumB
	stateReparandumI
	stateCueB
	stateCueI
)

var actionNames = []string{
	"KEEP", "B_OPENER", "I_OPENER", "S_FILLER", "B_FILLER", "I_FILLER", "E_FILLER",
	"S_RESTART", "B_RESTART", "I_RESTART", "E_RESTART", "B_REPARANDUM", "I_REPARANDUM", "B_CUE", "I_CUE",
}

var never = math.Inf(-1)

// crf is a linear-chain CRF: the score of starting, of ending and of going from one state
// (the row) to another. It is run over emissions, one row of state scores per atom.
type crf struct {
	Start []float64   `json:"start"`
	End   []float64   `json:"end"`
	Trans [][]float64 `json:"trans"`
}

func newCRF(states int) crf {
	c := crf{Start: make([]float64, states), End: make([]float64, states), Trans: make([][]float64, states)}
	for i := range c.Trans {
		c.Trans[i] = make([]float64, states)
	}
	return c
}

func (c crf) clone() crf {
	out := crf{Start: slices.Clone(c.Start), End: slices.Clone(c.End), Trans: make([][]float64, len(c.Trans))}
	for i, row := range c.Trans {
		out.Trans[i] = slices.Clone(row)
	}
	return out
}

func (c crf) validate(states int) error {
	bad := len(c.Start) != states || len(c.End) != states || len(c.Trans) != states
	for _, row := range c.Trans {
		bad = bad || len(row) != states
	}
	if bad {
		return errors.New("the action CRF has the wrong dimensions")
	}
	return nil
}

// viterbi is the best path.
func (c crf) viterbi(emissions [][]float32) []int {
	n, states := len(emissions), len(c.Start)
	if n == 0 {
		return nil
	}
	prev := make([]float64, states)
	for j := range prev {
		prev[j] = c.Start[j] + float64(emissions[0][j])
	}
	back := make([][]int, n)
	for t := 1; t < n; t++ {
		back[t] = make([]int, states)
		row := make([]float64, states)
		for j := range row {
			from := argmax(states, func(i int) float64 { return prev[i] + c.Trans[i][j] })
			back[t][j] = from
			row[j] = prev[from] + c.Trans[from][j] + float64(emissions[t][j])
		}
		prev = row
	}
	path := make([]int, n)
	path[n-1] = argmax(states, func(i int) float64 { return prev[i] + c.End[i] })
	for t := n - 1; t > 0; t-- {
		path[t-1] = back[t][path[t]]
	}
	return path
}

// forward is the summed score of every way to each state of the next atom; with deleted
// set, of every way that does not keep it.
func (c crf) forward(emission []float32, prev []float64, deleted bool) []float64 {
	out := make([]float64, len(prev))
	for j := range out {
		if deleted && j == stateKeep {
			out[j] = never
			continue
		}
		out[j] = float64(emission[j]) + logSum(len(prev), func(i int) float64 { return prev[i] + c.Trans[i][j] })
	}
	return out
}

// posteriors are the forward and backward scores and the total; ok is false when no path
// has a score.
func (c crf) posteriors(emissions [][]float32) (alpha, beta [][]float64, total float64, ok bool) {
	n, states := len(emissions), len(c.Start)
	alpha, beta = make([][]float64, n), make([][]float64, n)
	alpha[0] = make([]float64, states)
	for j := range alpha[0] {
		alpha[0][j] = c.Start[j] + float64(emissions[0][j])
	}
	for t := 1; t < n; t++ {
		alpha[t] = c.forward(emissions[t], alpha[t-1], false)
	}
	beta[n-1] = c.End
	for t := n - 2; t >= 0; t-- {
		beta[t] = make([]float64, states)
		for i := range beta[t] {
			beta[t][i] = logSum(states, func(j int) float64 {
				return c.Trans[i][j] + float64(emissions[t+1][j]) + beta[t+1][j]
			})
		}
	}
	total = logSum(states, func(i int) float64 { return alpha[n-1][i] + c.End[i] })
	return alpha, beta, total, !math.IsInf(total, 0) && !math.IsNaN(total)
}

// gated is the best path with each run of deletions kept only when it is likely enough as a
// whole: the probability that every atom of the run is deleted, one way or another, must
// reach floor. The product or the least of the atoms' own probabilities would not say that.
func (c crf) gated(emissions [][]float32, floor float64) []int {
	path := c.viterbi(emissions)
	if len(path) == 0 {
		return path
	}
	alpha, beta, total, ok := c.posteriors(emissions)
	if !ok {
		return make([]int, len(path))
	}
	for a := 0; a < len(path); {
		if path[a] == stateKeep {
			a++
			continue
		}
		b := a + 1
		for b < len(path) && path[b] != stateKeep {
			b++
		}
		inside := slices.Clone(alpha[a])
		inside[stateKeep] = never
		for t := a + 1; t < b; t++ {
			inside = c.forward(emissions[t], inside, true)
		}
		mass := logSum(len(inside), func(j int) float64 {
			if j == stateKeep {
				return never
			}
			return inside[j] + beta[b-1][j]
		})
		if math.Exp(mass-total) < floor {
			clear(path[a:b])
		}
		a = b
	}
	return path
}

// gatedSpans is the best path of begin (odd) and inside (even) labels with each span kept
// only when the probability of exactly that span reaches floor.
func (c crf) gatedSpans(emissions [][]float32, floor float64) []int {
	path := c.viterbi(emissions)
	if len(path) == 0 {
		return path
	}
	alpha, beta, total, ok := c.posteriors(emissions)
	if !ok {
		return make([]int, len(path))
	}
	for a := 0; a < len(path); {
		if path[a]%2 == 0 {
			path[a] = 0
			a++
			continue
		}
		inside, b, internal := path[a]+1, a+1, 0.0
		for ; b < len(path) && path[b] == inside; b++ {
			internal += c.Trans[path[b-1]][inside] + float64(emissions[b][inside])
		}
		mass := alpha[a][path[a]] + internal + beta[b-1][path[b-1]]
		if math.Exp(mass-total) < floor {
			clear(path[a:b])
		}
		a = b
	}
	return path
}

func argmax(n int, value func(int) float64) int {
	best, most := 0, never
	for i := range n {
		if v := value(i); v > most {
			best, most = i, v
		}
	}
	return best
}

// logSum is the logarithm of the sum of the values' exponentials.
func logSum(n int, value func(int) float64) float64 {
	sum := never
	for i := range n {
		v := value(i)
		switch {
		case math.IsInf(sum, -1):
			sum = v
		case !math.IsInf(v, -1):
			sum = max(sum, v) + math.Log1p(math.Exp(-math.Abs(sum-v)))
		}
	}
	return sum
}

// beginsAction reports whether a state may follow a finished span.
func beginsAction(j int) bool {
	switch j {
	case stateKeep, stateOpenerB, stateFillerS, stateFillerB, stateRestartS, stateRestartB, stateReparandumB:
		return true
	}
	return false
}

func actionAllowed(i, j int) bool {
	switch i {
	case stateFillerB, stateFillerI:
		return j == stateFillerI || j == stateFillerE
	case stateRestartB, stateRestartI:
		return j == stateRestartI || j == stateRestartE
	case stateReparandumB, stateReparandumI: // a correction needs its cue
		return j == stateReparandumI || j == stateCueB
	case stateOpenerB, stateOpenerI:
		return j == stateOpenerI || beginsAction(j)
	case stateCueB, stateCueI:
		return j == stateCueI || beginsAction(j)
	}
	return beginsAction(j)
}

// actionCRF is the model's CRF with the impossible steps ruled out and keepBias taken from
// every start of a deletion.
func actionCRF(weights crf, keepBias float64) crf {
	c := weights.clone()
	for j := range c.Start {
		switch {
		case !beginsAction(j):
			c.Start[j] = never
		case j != stateKeep:
			c.Start[j] -= keepBias
		}
		switch j {
		case stateFillerB, stateFillerI, stateRestartB, stateRestartI, stateReparandumB, stateReparandumI:
			c.End[j] = never
		}
		for i := range c.Trans {
			switch {
			case !actionAllowed(i, j):
				c.Trans[i][j] = never
			case i == stateKeep && j != stateKeep:
				c.Trans[i][j] -= keepBias
			}
		}
	}
	return c
}

// spanCRF has no weights: an inside label only follows its own span.
func spanCRF() crf {
	c := newCRF(len(spanNames))
	for j := 2; j < len(c.Start); j += 2 {
		c.Start[j] = never
		for i := range c.Trans {
			if i != j && i != j-1 {
				c.Trans[i][j] = never
			}
		}
	}
	return c
}
