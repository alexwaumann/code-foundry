package trash

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

// A test never moves anything to the Trash of whoever runs it.
func TestMoveRefusedInTests(t *testing.T) {
	p := filepath.Join(t.TempDir(), "kept")
	if err := os.WriteFile(p, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Move(p); !errors.Is(err, errInTest) {
		t.Fatalf("err = %v, want the refusal", err)
	}
	if _, err := os.Stat(p); err != nil {
		t.Errorf("the file moved: %v", err)
	}
}
