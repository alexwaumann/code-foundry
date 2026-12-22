package cleanup

import (
	"math"
	"slices"
	"testing"
)

func rows(n, width int, fill float32) [][]float32 {
	out := make([][]float32, n)
	for i := range out {
		out[i] = make([]float32, width)
		for j := range out[i] {
			out[i][j] = fill
		}
	}
	return out
}

func TestActionsAreWholeSpans(t *testing.T) {
	c := actionCRF(newCRF(len(actionNames)), 0)
	for _, span := range [][3]int{
		{stateFillerB, stateFillerI, stateFillerE},
		{stateRestartB, stateRestartI, stateRestartE},
		{stateReparandumB, stateReparandumI, stateCueB},
	} {
		e := rows(3, len(actionNames), 0)
		e[0][span[0]], e[1][span[1]], e[2][stateKeep] = 20, 20, 10
		if got := c.viterbi(e); !slices.Equal(got, span[:]) {
			t.Errorf("path %v, want %v", got, span)
		}
		if c.End[span[0]] != never || c.End[span[1]] != never {
			t.Errorf("a span may end at %v", span[:2])
		}
	}
	if c.Start[stateCueB] != never {
		t.Error("a cue may start a line")
	}
	for i := range c.Trans {
		if got, want := c.Trans[i][stateCueB] != never, i == stateReparandumB || i == stateReparandumI; got != want {
			t.Errorf("a cue after %s: %v", actionNames[i], got)
		}
	}
	spans := spanCRF()
	if got := spans.viterbi([][]float32{{0, 0, 9, 0, 0, 0, 0, 0, 0, 0, 0}}); got[0] != 0 {
		t.Errorf("an inside label starts a line: %v", got)
	}
	if spans.Trans[1][4] != never {
		t.Error("an inside label follows another span")
	}
}

func TestRunsAreGatedAsAWhole(t *testing.T) {
	c := newCRF(2)
	e := [][]float32{{0, 0.5}, {0, 0.5}, {5, 0}}
	// Each word is deleted with a probability of about .62, both with about .39.
	for floor, want := range map[float64][]int{0.5: {0, 0, 0}, 0.38: {1, 1, 0}} {
		if got := c.gated(e, floor); !slices.Equal(got, want) {
			t.Errorf("floor %v: %v, want %v", floor, got, want)
		}
	}
	if got := c.gated(nil, 0.5); len(got) != 0 {
		t.Errorf("nothing: %v", got)
	}
}

func TestViterbiIsTheBestLegalPath(t *testing.T) {
	c := actionCRF(newCRF(len(actionNames)), 0.7)
	e := rows(3, len(actionNames), 0)
	for i, row := range e {
		for j := range row {
			row[j] = float32((i*17+j*7)%23) / 7
		}
	}
	score := func(p []int) float64 {
		s := c.Start[p[0]] + c.End[p[2]] + c.Trans[p[0]][p[1]] + c.Trans[p[1]][p[2]]
		for i, state := range p {
			s += float64(e[i][state])
		}
		return s
	}
	best := never
	for a := range actionNames {
		for b := range actionNames {
			for z := range actionNames {
				best = max(best, score([]int{a, b, z}))
			}
		}
	}
	if got := score(c.viterbi(e)); math.Abs(got-best) > 1e-9 {
		t.Errorf("score %v, best %v", got, best)
	}
	// The bias counts once for a span, where it starts.
	if c.Trans[stateKeep][stateFillerB] != -0.7 || c.Trans[stateFillerB][stateFillerI] != 0 || c.Trans[stateFillerI][stateFillerE] != 0 {
		t.Error("the bias is not counted once for a span")
	}
}

func TestSpansAreGatedOneByOne(t *testing.T) {
	c := spanCRF()
	row := func(values map[int]float32) []float32 {
		r := rows(1, len(spanNames), -20)[0]
		for i, v := range values {
			r[i] = v
		}
		return r
	}
	begin, inside := row(map[int]float32{0: 1, 7: 0.8}), row(map[int]float32{0: 0.8, 8: 1.1})
	number := [][]float32{row(map[int]float32{1: 8}), row(map[int]float32{2: 8})}
	for _, tc := range []struct {
		e     [][]float32
		floor float64
		want  []int
	}{
		{[][]float32{begin, inside}, 0.5, []int{0, 0}}, // the best path, with a probability of .38
		{[][]float32{begin, inside}, 0.35, []int{7, 8}},
		{append(number, begin, inside), 0.5, []int{1, 2, 0, 0}},
	} {
		if got := c.gatedSpans(tc.e, tc.floor); !slices.Equal(got, tc.want) {
			t.Errorf("floor %v: %v, want %v", tc.floor, got, tc.want)
		}
	}
}
