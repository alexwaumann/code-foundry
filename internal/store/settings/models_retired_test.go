package settings

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// A model setting that names a retired model, or an effort setting a retired level, reads
// as its replacement, with no issue, and the next save writes the replacement. A value
// without a retired one is left as it is.
// (models.utility also goes back to its default once: TestUtilityModelReset. A
// threads.default_model on a Sonnet that was the default moved to Opus 5.5 once:
// TestDefaultModelMovesToOpus; here that step is already done.)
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
			if err := os.WriteFile(path+ClearedSuffix, []byte(defaultModelOpus+"\n"), 0o600); err != nil {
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

// models.utility goes back to its default once, whatever it held: on load it reads as
// unset (no issue), and the next save leaves it out. A model picked after that stays.
// Each step opens the store anew (a restart), sets the file by hand, or saves from the
// app.
func TestUtilityModelReset(t *testing.T) {
	const def = "claude-sonnet-5-5[1m]"
	type step = resetStep
	tests := []resetTest{
		{name: "a listed model goes back to the default; a later pick stays", file: "[models]\nutility = \"claude-haiku-5-5[1m]\"\n", steps: []step{
			{open: true, want: def},
			{update: map[string]string{KeyUtilityModel: "claude-haiku-5-5[1m]"}, want: "claude-haiku-5-5[1m]", done: true},
			{open: true, want: "claude-haiku-5-5[1m]", done: true},
		}},
		{name: "a retired model goes back to the default", file: "[models]\nutility = \"claude-sonnet-4-6[1m]\"\n", steps: []step{
			{open: true, want: def},
			{update: map[string]string{KeyFontSize: "14"}, want: def, done: true},
			{open: true, want: def, done: true},
		}},
		{name: "the moved key goes back to the default too", file: "[threads]\nnaming_model = \"claude-haiku-5-5[1m]\"\n", steps: []step{
			{open: true, want: def},
			{update: map[string]string{KeyFontSize: "14"}, want: def, done: true},
		}},
		{name: "a restart before any save resets it again", file: "[models]\nutility = \"claude-opus-5-5[1m]\"\n", steps: []step{
			{open: true, want: def},
			{open: true, want: def},
		}},
		{name: "no value: done at once, and a later one is the user's", file: "[appearance]\nfont_size = 15\n", steps: []step{
			{open: true, want: def, done: true},
			{file: "[models]\nutility = \"claude-haiku-5-5[1m]\"\n", want: "claude-haiku-5-5[1m]", done: true},
			{open: true, want: "claude-haiku-5-5[1m]", done: true},
		}},
		{name: "already done: a listed value stays", marker: utilityModelReset + "\n", file: "[models]\nutility = \"claude-opus-5-5[1m]\"\n", steps: []step{
			{open: true, want: "claude-opus-5-5[1m]", done: true},
		}},
		{name: "already done: a retired value reads as its replacement", marker: utilityModelReset + "\n", file: "[models]\nutility = \"claude-opus-4-8[1m]\"\n", steps: []step{
			{open: true, want: "claude-opus-5-5[1m]", done: true},
		}},
		{name: "already done: Haiku 4.5 reads as Sonnet 5.5", marker: utilityModelReset + "\n", file: "[models]\nutility = \"claude-4.5-haiku[1m]\"\n", steps: []step{
			{open: true, want: "claude-sonnet-5-5[1m]", done: true},
		}},
	}
	runResetTests(t, KeyUtilityModel, utilityModelReset, tests)
}

// Opus 5.5 took over from Sonnet 5.5 as threads.default_model's default: a file still on
// an old default (Sonnet 5.5, or a retired Sonnet) follows the new one, any other model
// stays (Haiku 4.5 too, which reads as Sonnet 5.5), and Sonnet 5.5 picked after that
// stays.
func TestDefaultModelMovesToOpus(t *testing.T) {
	const def, sonnet, haiku = "claude-opus-5-5[1m]", "claude-sonnet-5-5[1m]", "claude-haiku-5-5[1m]"
	type step = resetStep
	set := func(v string) string { return "[threads]\ndefault_model = \"" + v + "\"\n" }
	tests := []resetTest{
		{name: "the old default follows the new one; picking Sonnet again stays", file: set(sonnet), steps: []step{
			{open: true, want: def},
			{update: map[string]string{KeyDefaultModel: sonnet}, want: sonnet, done: true},
			{open: true, want: sonnet, done: true},
		}},
		{name: "the old default is left out of the next save", file: set(sonnet), steps: []step{
			{open: true, want: def},
			{update: map[string]string{KeyFontSize: "14"}, want: def, done: true},
			{open: true, want: def, done: true},
		}},
		{name: "a retired Sonnet follows too, at every start until a save", file: set("claude-sonnet-5[1m]"), steps: []step{
			{open: true, want: def},
			{open: true, want: def},
		}},
		{name: "another model is the user's choice", file: set(haiku), steps: []step{
			{open: true, want: haiku, done: true},
			{file: set(sonnet), want: sonnet, done: true},
		}},
		{name: "Haiku 4.5 was picked: it reads as Sonnet 5.5 and stays there", file: set("claude-4.5-haiku[1m]"), steps: []step{
			{open: true, want: sonnet, done: true},
			{update: map[string]string{KeyFontSize: "14"}, want: sonnet, done: true},
			{open: true, want: sonnet, done: true},
		}},
		{name: "no value: the new default, and Sonnet set later stays", file: "[appearance]\nfont_size = 15\n", steps: []step{
			{open: true, want: def, done: true},
			{file: set(sonnet), want: sonnet, done: true},
			{open: true, want: sonnet, done: true},
		}},
		{name: "already done: Sonnet stays", marker: defaultModelOpus + "\n", file: set(sonnet), steps: []step{
			{open: true, want: sonnet, done: true},
		}},
	}
	runResetTests(t, KeyDefaultModel, defaultModelOpus, tests)
}

// resetStep is one step of a once clear's test: open the store anew (a restart), set the
// file by hand, or save from the app.
type resetStep struct {
	open   bool
	file   string            // write this file by hand first, then reload
	update map[string]string // save from the app
	want   string            // the key's value after the step
	done   bool              // the clear is recorded in the marker file
}

type resetTest struct {
	name   string
	marker string
	file   string
	steps  []resetStep
}

// runResetTests runs tests of the once clear id on key.
func runResetTests(t *testing.T, key, id string, tests []resetTest) {
	t.Helper()
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), FileName)
			marker := path + ClearedSuffix
			if err := os.WriteFile(path, []byte(tt.file), 0o600); err != nil {
				t.Fatal(err)
			}
			if tt.marker != "" {
				if err := os.WriteFile(marker, []byte(tt.marker), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			var s *Store
			for i, st := range tt.steps {
				switch {
				case st.open:
					if s != nil {
						_ = s.Close()
					}
					s = reopen(t, path)
				case st.file != "":
					if err := os.WriteFile(path, []byte(st.file), 0o600); err != nil {
						t.Fatal(err)
					}
					s.reload()
				case st.update != nil:
					if _, err := s.Update(context.Background(), st.update); err != nil {
						t.Fatalf("step %d: %v", i, err)
					}
				}
				snap := s.Snapshot()
				if got := snap.Values[key]; got != st.want {
					t.Errorf("step %d: %s = %q, want %q", i, key, got, st.want)
				}
				if len(snap.Issues) != 0 {
					t.Errorf("step %d: issues %v", i, snap.Issues)
				}
				data, _ := os.ReadFile(marker)
				if done := strings.Contains(string(data), id+"\n"); done != st.done {
					t.Errorf("step %d: marker %q, want done %v", i, data, st.done)
				}
			}
			_ = s.Close()
		})
	}
}

// A settings file that does not parse falls back to the last good copy: its
// models.utility goes back to the default as well, its retired models read as their
// replacements, and the reset stays pending (the file itself was not read).
func TestUtilityModelResetFromLastGood(t *testing.T) {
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
		t.Errorf("models.utility = %q, want the default", got)
	}
	if got := snap.Values[KeyDefaultModel]; got != "claude-opus-5-5[1m]" {
		t.Errorf("threads.default_model = %q, want Opus 5.5", got)
	}
	if len(snap.Issues) != 0 {
		t.Errorf("issues %v", snap.Issues)
	}
	if data, _ := os.ReadFile(path + ClearedSuffix); strings.Contains(string(data), utilityModelReset) {
		t.Errorf("marker %q: the reset is done before the file was read", data)
	}
}
