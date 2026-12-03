package layout

import (
	"slices"
	"testing"
)

func TestOwners(t *testing.T) {
	tests := []struct {
		name     string
		creators map[string]string
		thread   string
		want     []string
	}{
		{"no map: its own lead", nil, "a", []string{"a"}},
		{"a child", map[string]string{"c": "l"}, "c", []string{"c", "l"}},
		{"a grandchild, nearest first", map[string]string{"c": "l", "g": "c"}, "g", []string{"g", "c", "l"}},
		{"a removed creator is not in the map", map[string]string{"g": "c"}, "g", []string{"g", "c"}},
		{"a cycle stops", map[string]string{"a": "b", "b": "a"}, "a", []string{"a", "b"}},
		{"its own creator", map[string]string{"a": "a"}, "a", []string{"a"}},
		{"a cycle above it", map[string]string{"g": "a", "a": "b", "b": "a"}, "g", []string{"g", "a", "b"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			tx := &tx{st: &State{}, opts: Options{Creators: tt.creators}}
			if got := tx.owners(tt.thread); !slices.Equal(got, tt.want) {
				t.Errorf("owners(%s) = %v, want %v", tt.thread, got, tt.want)
			}
		})
	}
}
