package project

import (
	"errors"
	"testing"
)

func TestCheckoutBranchReadsCurrentPlacement(t *testing.T) {
	f := newCompareFixture(t)
	for _, step := range []struct {
		name   string
		change []string
		want   string
	}{
		{"original", nil, "feat/x"},
		{"switched", []string{"switch", "-c", "feat/y"}, "feat/y"},
		{"detached", []string{"switch", "--detach"}, ""},
	} {
		t.Run(step.name, func(t *testing.T) {
			if step.change != nil {
				git(t, f.path, step.change...)
			}
			if got, err := f.h.store.CheckoutBranch(t.Context(), f.id, f.path); err != nil || got != step.want {
				t.Fatalf("branch = %q, %v", got, err)
			}
		})
	}
	if _, err := f.h.store.CheckoutBranch(t.Context(), "other", f.path); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unrelated project: %v", err)
	}
}
