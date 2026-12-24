package upgrade

import (
	"slices"
	"strings"
	"testing"
)

// step100 is the step of to100 with this name.
func step100(t *testing.T, name string) Step {
	t.Helper()
	i := slices.IndexFunc(to100, func(s Step) bool { return s.Name == name })
	if i < 0 {
		t.Fatalf("to100 has no step %s", name)
	}
	return to100[i]
}

func TestDefaultModel(t *testing.T) {
	const sonnet = `default_model = "claude-sonnet-5-5[1m]"`
	const before, after = "# mine\n[threads]\n", "\n# also mine\ndefault_effort = \"low\"\n[mystery]\nanswer = 42\n"
	tests := []struct {
		name    string
		file    string
		cleared string // settings.toml.cleared
		want    string // the file after the start; "" when it stays as it is
	}{
		{name: "the old default goes, and nothing else", file: before + sonnet + after, want: before + after[1:]},
		{name: "so does a retired one", file: before + `default_model = "claude-sonnet-5[1m]"` + after, want: before + after[1:]},
		{name: "alone in its table, as the last line", file: before + sonnet, want: before},
		{name: "a dotted key", file: "threads." + sonnet + "\n[mystery]\nanswer = 42\n", want: "[mystery]\nanswer = 42\n"},
		{name: "the same words in a comment and in another table", file: "# " + sonnet + "\n[other]\n" + sonnet + "\n[threads]\n" + sonnet + "\n",
			want: "# " + sonnet + "\n[other]\n" + sonnet + "\n[threads]\n"},
		{name: "on one line with another setting", file: "threads = { default_effort = \"low\", " + sonnet + " }\n"},
		{name: "another model was picked", file: before + `default_model = "claude-haiku-5-5[1m]"` + after},
		{name: "Haiku 4.5 was picked, though 1.0.0 reads it as Sonnet 5.5", file: before + `default_model = "claude-4.5-haiku[1m]"` + after},
		{name: "none is set", file: "[appearance]\nfont_size = 15\n"},
		{name: "no settings file"},
		{name: "a tip build did it before: Sonnet was picked since", file: before + sonnet + after,
			cleared: "some.other\nthreads.default_model-opus-5-5-2026-12\n"},
		{name: "a tip build had not done it yet", file: before + sonnet + after, cleared: "some.other\n", want: before + after[1:]},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			h := oldHome(t)
			if tt.file != "" {
				h.write("settings.toml", tt.file)
			}
			if tt.cleared != "" {
				h.write("settings.toml.cleared", tt.cleared)
			}
			want, copies := tt.want, 1
			if want == "" {
				want, copies = tt.file, 0
			}
			// The second start is that of a daemon killed before it recorded the step.
			for range 2 {
				if err := h.start(step100(t, "default-model")); err != nil {
					t.Fatal(err)
				}
				if got := h.read("settings.toml"); got != want {
					t.Errorf("the file is %q, want %q", got, want)
				}
				if h.read("upgrades/done") != "1.0.0/default-model\n" {
					t.Errorf("record %q", h.read("upgrades/done"))
				}
				h.write("upgrades/done", "")
			}
			if got := h.copies(); len(got) != copies {
				t.Errorf("copies %v, want %d", got, copies)
			}
		})
	}

	t.Run("Sonnet picked after the step stays", func(t *testing.T) {
		h := oldHome(t)
		for range 2 {
			h.write("settings.toml", before+sonnet)
			if err := h.start(step100(t, "default-model")); err != nil {
				t.Fatal(err)
			}
		}
		if got := h.read("settings.toml"); got != before+sonnet {
			t.Errorf("the file is %q", got)
		}
	})

	// The user has to correct the file, and the app runs meanwhile.
	t.Run("a file that does not parse", func(t *testing.T) {
		h := oldHome(t)
		h.write("settings.toml", "[threads\n")
		if err := h.start(step100(t, "default-model")); err != nil {
			t.Fatal(err)
		}
		if h.read("settings.toml") != "[threads\n" || h.read("upgrades/done") != "" || !strings.Contains(h.log.String(), "level=ERROR") {
			t.Errorf("record %q, log:\n%s", h.read("upgrades/done"), h.log.String())
		}
	})
}
