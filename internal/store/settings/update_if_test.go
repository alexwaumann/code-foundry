package settings

import (
	"context"
	"errors"
	"testing"
)

func TestUpdateIf(t *testing.T) {
	tests := []struct {
		name      string
		want      string
		wantErr   error
		wantAfter string
	}{
		{name: "shows what the caller saw", want: "14", wantAfter: "16"},
		{name: "changed since", want: "12", wantErr: ErrNotAsExpected, wantAfter: "14"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			s, _, _ := openTest(t, "")
			if _, err := s.Update(context.Background(), map[string]string{KeyFontSize: "14"}); err != nil {
				t.Fatal(err)
			}
			_, err := s.UpdateIf(context.Background(), KeyFontSize, tt.want, "16")
			if !errors.Is(err, tt.wantErr) {
				t.Fatalf("err = %v, want %v", err, tt.wantErr)
			}
			if got := s.Snapshot().Values[KeyFontSize]; got != tt.wantAfter {
				t.Errorf("font size = %s, want %s", got, tt.wantAfter)
			}
		})
	}
}

// The value compared is the effective one: a key the file leaves out shows its default.
func TestUpdateIfComparesTheDefault(t *testing.T) {
	s, _, _ := openTest(t, "")
	def := s.Snapshot().Values[KeyThemeDark]
	if _, err := s.UpdateIf(context.Background(), KeyThemeDark, def, "nord"); err != nil {
		t.Fatal(err)
	}
	if got := s.Snapshot().Values[KeyThemeDark]; got != "nord" {
		t.Errorf("dark theme = %s", got)
	}
}
