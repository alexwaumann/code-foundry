package daemon

import (
	"maps"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

func TestLayoutCreators(t *testing.T) {
	tests := []struct {
		name    string
		threads []thread.Thread
		want    map[string]string
	}{
		{"none", nil, map[string]string{}},
		{"a lead and its child", []thread.Thread{{ID: "lead"}, {ID: "kid", CreatedBy: "lead"}}, map[string]string{"kid": "lead"}},
		{"a grandchild", []thread.Thread{{ID: "lead"}, {ID: "kid", CreatedBy: "lead"}, {ID: "grand", CreatedBy: "kid"}}, map[string]string{"kid": "lead", "grand": "kid"}},
		{"a removed creator is left out", []thread.Thread{{ID: "kid", CreatedBy: "gone"}}, map[string]string{}},
		{"a cycle is kept as it is (the layout stops walking it)", []thread.Thread{{ID: "a", CreatedBy: "b"}, {ID: "b", CreatedBy: "a"}}, map[string]string{"a": "b", "b": "a"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := creatorsOf(&thread.Snapshot{Threads: tt.threads}); !maps.Equal(got, tt.want) {
				t.Errorf("creatorsOf = %v, want %v", got, tt.want)
			}
		})
	}
}

func TestLayoutCreatorsBuildsOncePerSnapshot(t *testing.T) {
	var snap *thread.Snapshot
	f := layoutCreators(func() *thread.Snapshot { return snap })
	if f() != nil {
		t.Fatal("before the thread store opens: nil")
	}
	snap = &thread.Snapshot{Threads: []thread.Thread{{ID: "lead"}, {ID: "kid", CreatedBy: "lead"}}}
	a, b := f(), f()
	a["probe"] = "x" // the same map both times: built once for this snapshot
	if b["probe"] != "x" {
		t.Error("the map was built twice for one snapshot")
	}
	snap = &thread.Snapshot{Threads: []thread.Thread{{ID: "kid", CreatedBy: "lead"}}}
	if got := f(); len(got) != 0 {
		t.Errorf("after the lead was removed: %v, want empty", got)
	}
}
