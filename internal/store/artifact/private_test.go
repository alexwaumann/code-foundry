package artifact

import (
	"slices"
	"testing"
)

// Ember's artifacts: what is private, to whom, and what others are shown of the rest.
func TestPrivate(t *testing.T) {
	resident := func(id string) bool { return id == "s-ember" }
	ember, worker := Link{ThreadID: "s-ember", Source: Attached}, Link{ThreadID: "s-1", Source: Attached}
	off := worker
	off.Off = true
	user, embers, workers, page := Who{User: true}, Who{Thread: "s-ember"}, Who{Thread: "s-1"}, Who{}
	for _, tc := range []struct {
		name    string
		a       Artifact
		private bool
	}{
		{"Ember's alone", Artifact{Links: []Link{ember}}, true},
		{"Ember's, a worker's link taken off", Artifact{Links: []Link{ember, off}}, true},
		{"Ember's, saved", Artifact{Links: []Link{ember}, Saved: true}, false},
		{"Ember's and a worker's", Artifact{Links: []Link{ember, worker}}, false},
		{"a worker's", Artifact{Links: []Link{worker}}, false},
		{"nobody's, saved", Artifact{Saved: true}, false},
	} {
		if got := Private(&tc.a, resident); got != tc.private {
			t.Errorf("%s: Private = %v", tc.name, got)
		}
		for who, kept := range map[Who]bool{user: false, embers: false, workers: tc.private, page: tc.private} {
			if got := KeptFrom(&tc.a, who, resident); got != kept {
				t.Errorf("%s: KeptFrom(%+v) = %v, want %v", tc.name, who, got, kept)
			}
		}
	}

	a := &Artifact{Links: []Link{ember, worker}, Versions: []Version{{Number: 1, ThreadID: "s-ember"}, {Number: 2, ThreadID: "s-1"}}}
	for who, want := range map[Who][]string{user: {"s-ember", "s-1", "s-ember", "s-1"}, embers: {"s-ember", "s-1", "s-ember", "s-1"}, workers: {"s-1", "", "s-1"}, page: {"s-1", "", "s-1"}} {
		s := Shown(a, who, resident)
		var got []string
		for _, l := range s.Links {
			got = append(got, l.ThreadID)
		}
		got = append(got, s.Versions[0].ThreadID, s.Versions[1].ThreadID)
		if !slices.Equal(got, want) {
			t.Errorf("Shown(%+v): links and versions' threads %q, want %q", who, got, want)
		}
	}
	if len(a.Links) != 2 || a.Versions[0].ThreadID != "s-ember" {
		t.Errorf("Shown changed the record: %+v", a)
	}
}
