package settings

import (
	"context"
	"log/slog"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// A model setting that names a retired model, or an effort setting a retired level, reads
// as its replacement, with no issue, and the next save writes the replacement. A value
// without a retired one is left as it is.
// (That a threads.default_model still on an old default follows the new one is a step of
// internal/upgrade, before the store opens.)
func TestRetiredModelSettings(t *testing.T) {
	tests := []struct {
		name string
		file string
		want map[string]string // effective values
		// saved are lines the file holds after a save from the app; gone are lines it no
		// longer holds.
		saved, gone []string
	}{
		{
			name:  "default model, Sonnet",
			file:  "[threads]\ndefault_model = \"claude-sonnet-5[1m]\"\n",
			want:  map[string]string{KeyDefaultModel: "claude-sonnet-5-5[1m]"},
			saved: []string{"default_model = \"claude-sonnet-5-5[1m]\"\n"},
			gone:  []string{"claude-sonnet-5[1m]"},
		},
		{
			name: "default model, Sonnet 4.6",
			file: "[threads]\ndefault_model = \"claude-sonnet-4-6[1m]\"\n",
			want: map[string]string{KeyDefaultModel: "claude-sonnet-5-5[1m]"},
		},
		{
			name:  "default model, Opus 4.8",
			file:  "[threads]\ndefault_model = \"claude-opus-4-8[1m]\"\n",
			want:  map[string]string{KeyDefaultModel: "claude-opus-5-5[1m]"},
			saved: []string{"default_model = \"claude-opus-5-5[1m]\"\n"},
		},
		{
			name: "default model, Opus 4.7",
			file: "[threads]\ndefault_model = \"claude-opus-4-7[1m]\"\n",
			want: map[string]string{KeyDefaultModel: "claude-opus-5-5[1m]"},
		},
		{
			name:  "Ember's model",
			file:  "[ember]\nmodel = \"claude-opus-4-7[1m]\"\n",
			want:  map[string]string{KeyEmberModel: "claude-opus-5-5[1m]"},
			saved: []string{"model = \"claude-opus-5-5[1m]\"\n"},
		},
		{
			name:  "two retired workers become one",
			file:  "[ember]\nworker_models = \"claude-opus-4-7[1m], claude-opus-4-8[1m]\"\n",
			want:  map[string]string{KeyEmberWorkerModels: `["claude-opus-5-5[1m]"]`},
			saved: []string{"worker_models = \"claude-opus-5-5[1m]\"\n"},
		},
		{
			name: "a retired worker beside its replacement",
			file: "[ember]\nworker_models = \"claude-opus-5-5[1m],claude-opus-4-8[1m],claude-haiku-5-5[1m]\"\n",
			want: map[string]string{KeyEmberWorkerModels: `["claude-opus-5-5[1m]","claude-haiku-5-5[1m]"]`},
		},
		{
			name: "a retired worker among others keeps their order",
			file: "[ember]\nworker_models = \"claude-haiku-5-5[1m],claude-sonnet-4-6[1m]\"\n",
			want: map[string]string{KeyEmberWorkerModels: `["claude-haiku-5-5[1m]","claude-sonnet-5-5[1m]"]`},
		},
		{
			name:  "the utility model, Opus 4.8",
			file:  "[models]\nutility = \"claude-opus-4-8[1m]\"\n",
			want:  map[string]string{KeyUtilityModel: "claude-opus-5-5[1m]"},
			saved: []string{"utility = \"claude-opus-5-5[1m]\"\n"},
		},
		{
			name:  "the utility model under its old key",
			file:  "[threads]\nnaming_model = \"claude-haiku-5-5[1m]\"\n",
			want:  map[string]string{KeyUtilityModel: "claude-haiku-5-5[1m]"},
			saved: []string{"utility = \"claude-haiku-5-5[1m]\"\n"},
			gone:  []string{"naming_model"},
		},
		// Haiku 4.5 is replaced by Sonnet 5.5 (not Haiku 5.5), in every model setting.
		{
			name:  "default model, Haiku 4.5",
			file:  "[threads]\ndefault_model = \"claude-4.5-haiku[1m]\"\n",
			want:  map[string]string{KeyDefaultModel: "claude-sonnet-5-5[1m]"},
			saved: []string{"default_model = \"claude-sonnet-5-5[1m]\"\n"},
			gone:  []string{"claude-4.5-haiku[1m]"},
		},
		{
			name:  "Ember's model, Haiku 4.5",
			file:  "[ember]\nmodel = \"claude-4.5-haiku[1m]\"\n",
			want:  map[string]string{KeyEmberModel: "claude-sonnet-5-5[1m]"},
			saved: []string{"model = \"claude-sonnet-5-5[1m]\"\n"},
			gone:  []string{"claude-4.5-haiku[1m]"},
		},
		{
			name:  "a Haiku 4.5 worker beside Sonnet 5.5 becomes one",
			file:  "[ember]\nworker_models = \"claude-sonnet-5-5[1m],claude-4.5-haiku[1m],claude-opus-5-5[1m]\"\n",
			want:  map[string]string{KeyEmberWorkerModels: `["claude-sonnet-5-5[1m]","claude-opus-5-5[1m]"]`},
			saved: []string{"worker_models = \"claude-sonnet-5-5[1m], claude-opus-5-5[1m]\"\n"},
		},
		// The retired effort level max reads as xhigh, in every effort setting that offered it.
		{
			name:  "default effort, max",
			file:  "[threads]\ndefault_effort = \"max\"\n",
			want:  map[string]string{KeyDefaultEffort: "xhigh"},
			saved: []string{"default_effort = \"xhigh\"\n"},
			gone:  []string{"max"},
		},
		{
			name:  "Ember's worker effort, max",
			file:  "[ember]\nworker_effort = \"max\"\n",
			want:  map[string]string{KeyEmberWorkerEffort: "xhigh"},
			saved: []string{"worker_effort = \"xhigh\"\n"},
			gone:  []string{"max"},
		},
		{
			name: "explicit listed values are untouched",
			file: "[threads]\ndefault_model = \"claude-haiku-5-5[1m]\"\ndefault_effort = \"xhigh\"\n[ember]\nmodel = \"claude-sonnet-5-5[1m]\"\n" +
				"worker_models = \"claude-haiku-5-5[1m], claude-opus-5-5[1m]\"\nworker_effort = \"low\"\n",
			want: map[string]string{
				KeyDefaultModel: "claude-haiku-5-5[1m]", KeyEmberModel: "claude-sonnet-5-5[1m]",
				KeyEmberWorkerModels: `["claude-haiku-5-5[1m]","claude-opus-5-5[1m]"]`,
				KeyDefaultEffort:     "xhigh", KeyEmberWorkerEffort: "low",
			},
			saved: []string{"default_model = \"claude-haiku-5-5[1m]\"\n", "worker_models = \"claude-haiku-5-5[1m], claude-opus-5-5[1m]\"\n", "default_effort = \"xhigh\"\n"},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), FileName)
			if err := os.WriteFile(path, []byte(tt.file), 0o600); err != nil {
				t.Fatal(err)
			}
			s := reopen(t, path)
			defer func() { _ = s.Close() }()
			snap := s.Snapshot()
			if len(snap.Issues) != 0 {
				t.Errorf("issues %v", snap.Issues)
			}
			for k, want := range tt.want {
				if got := snap.Values[k]; got != want {
					t.Errorf("%s = %q, want %q", k, got, want)
				}
			}
			if got := Read(path); got.Threads.DefaultModel != snap.Settings.Threads.DefaultModel || !reflect.DeepEqual(got.Ember, snap.Settings.Ember) {
				t.Errorf("Read = %+v / %+v, want the store's %+v / %+v", got.Threads, got.Ember, snap.Settings.Threads, snap.Settings.Ember)
			}
			if _, err := s.Update(context.Background(), map[string]string{KeyFontSize: "14"}); err != nil {
				t.Fatal(err)
			}
			data, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			out := string(data)
			for _, line := range tt.saved {
				if !strings.Contains(out, "\n"+line) {
					t.Errorf("saved file lacks %q:\n%s", line, out)
				}
			}
			for _, old := range tt.gone {
				if strings.Contains(out, "= \""+old) {
					t.Errorf("saved file still sets %q:\n%s", old, out)
				}
			}
		})
	}
}

// reopen opens a store on path with the test commands, as the daemon does at start.
func reopen(t *testing.T, path string) *Store {
	t.Helper()
	s, err := Open(context.Background(), Options{Path: path, Log: slog.New(slog.DiscardHandler)})
	if err != nil {
		t.Fatal(err)
	}
	s.SetCommands(testCmds)
	return s
}

// A settings file that does not parse falls back to the last good copy, whose retired
// models read as their replacements too.
func TestRetiredModelsFromLastGood(t *testing.T) {
	path := filepath.Join(t.TempDir(), FileName)
	good := "[models]\nutility = \"claude-4.5-haiku[1m]\"\n[threads]\ndefault_model = \"claude-opus-4-8[1m]\"\n"
	if err := os.WriteFile(path+LastGoodSuffix, []byte(good), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("[models\nbroken"), 0o600); err != nil {
		t.Fatal(err)
	}
	s := reopen(t, path)
	defer func() { _ = s.Close() }()
	snap := s.Snapshot()
	if snap.LoadError == "" {
		t.Fatal("want a load error")
	}
	if got := snap.Values[KeyUtilityModel]; got != "claude-sonnet-5-5[1m]" {
		t.Errorf("models.utility = %q, want Haiku 4.5's replacement", got)
	}
	if got := snap.Values[KeyDefaultModel]; got != "claude-opus-5-5[1m]" {
		t.Errorf("threads.default_model = %q, want Opus 5.5", got)
	}
	if len(snap.Issues) != 0 {
		t.Errorf("issues %v", snap.Issues)
	}
}
