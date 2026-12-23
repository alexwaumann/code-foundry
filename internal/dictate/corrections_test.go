package dictate

import (
	"os"
	"strings"
	"testing"
)

// editCase is a line of testdata/corrections_*.txt.
type editCase struct {
	line            int
	written, edited string
	// want is the third column.
	want string
}

func readEdits(t *testing.T, path string) []editCase {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var out []editCase
	n := 0
	for line := range strings.Lines(string(b)) {
		n++
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		parts := strings.Split(line, "|")
		if len(parts) < 2 {
			t.Fatalf("%s:%d: no |", path, n)
		}
		c := editCase{line: n, written: strings.TrimSpace(parts[0]), edited: strings.TrimSpace(parts[1])}
		if len(parts) > 2 {
			c.want = strings.TrimSpace(parts[2])
		}
		out = append(out, c)
	}
	return out
}

func english(t *testing.T) wordList {
	t.Helper()
	l := readWordList(wordListFile)
	if l == nil {
		t.Skip("no " + wordListFile)
	}
	return l
}

func termText(t Correction) string {
	if len(t.Misheard) == 0 {
		return t.Spell
	}
	return t.Spell + " = " + strings.Join(t.Misheard, ", ")
}

// TestCorrections holds the two tables: what is learned from corrections, and that ordinary edits
// teach nothing (docs/notes/dictation-corrections.md has the counts).
func TestCorrections(t *testing.T) {
	l := english(t)
	for _, tt := range []struct{ file, not string }{
		{"testdata/corrections_true.txt", "missed: "},
		{"testdata/corrections_ordinary.txt", "slips: "},
	} {
		plain, marked := 0, 0
		for _, c := range readEdits(t, tt.file) {
			var texts []string
			for _, term := range corrections(c.written, c.edited, l) {
				if !term.Learned {
					t.Errorf("%s:%d: a term is not marked learned", tt.file, c.line)
				}
				texts = append(texts, termText(term))
			}
			got := strings.Join(texts, "; ")
			want, isMarked := strings.CutPrefix(c.want, tt.not)
			if isMarked && tt.not == "missed: " {
				want = ""
			}
			if isMarked {
				marked++
			} else {
				plain++
			}
			if got != want {
				t.Errorf("%s:%d: %q to %q teaches %q, want %q", tt.file, c.line, c.written, c.edited, got, want)
			}
		}
		t.Logf("%s: %d, and %d marked %q", tt.file, plain, marked, tt.not)
	}
}

func TestCorrectionsReadTheEditAsAWhole(t *testing.T) {
	l := english(t)
	long := strings.Repeat("and then the test ran again ", 80)
	for _, tt := range []struct{ name, written, edited, want string }{
		{"unchanged", "Ask Kovalchik.", "Ask Kovalchik.", ""},
		{"cleared", "Ask Kovalchik about it.", "", ""},
		{"nothing was dictated", "", "Ask Kowalczyk.", ""},
		{"a rewritten sentence", "Ask Kovalchik if the old build still works there.", "Tell Kowalczyk that new builds work now everywhere.", ""},
		{"a correction in a reworded one", "Ask Kovalchik if the old build works.", "Ask Kowalczyk whether the build works.", "Kowalczyk"},
		{"two in one text", "Ask Kovalchik about cube cuttle today.", "Ask Kowalczyk about kubectl today.", "Kowalczyk; kubectl = cube cuttle"},
		{"the same one twice", "Ask Kovalchik. Then tell Kovalchik.", "Ask Kowalczyk. Then tell Kowalczyk.", "Kowalczyk"},
		{"typed on after the last word", "Ask Kovalchik", "Ask Kowalczyk about the plan for tomorrow", "Kowalczyk"},
		{"typed before the first word", "cube cuttle is slow", "I think that kubectl is slow", "kubectl = cube cuttle"},
		{"a possessive", "It is Kovalchik's branch.", "It is Kowalczyk's branch.", "Kowalczyk"},
		{"in marks", "Run cube cuttle, please.", "Run `kubectl`, please.", "kubectl = cube cuttle"},
		{"with more code than the word", "Run cube cuttle, please.", "Run `kubectl --all`, please.", ""},
		{"a name that opens a sentence", "Kovalchik is out.", "Kowalczyk is out.", ""},
		{"a small word that opens one", "Cube cuttle is slow.", "kubectl is slow.", "kubectl = Cube cuttle"},
		{"a capital only the sentence gives", "Cube cuttle is slow.", "Kubectl is slow.", ""},
		{"on another line", "Notes\nCube cuttle is slow.", "Notes\nKubectl is slow.", ""},
		{"a tag in its place", "Ask Kovalchik about it.", "Ask \ufffc about it.", ""},
		{"too long to compare", long + "Kovalchik", long + "Kowalczyk", ""},
	} {
		var texts []string
		for _, term := range corrections(tt.written, tt.edited, l) {
			texts = append(texts, termText(term))
		}
		if got := strings.Join(texts, "; "); got != tt.want {
			t.Errorf("%s: %q, want %q", tt.name, got, tt.want)
		}
	}
	if got := corrections("Ask Kovalchik.", "Ask Kowalczyk.", nil); got != nil {
		t.Errorf("without the word list: %v", got)
	}
}

// TestCorrectionsOfOtherNames swaps every name on the Mac's list for every other that starts with
// the same letter. Those that sound the same may be learned; none gets a misheard form, which would
// rename people.
func TestCorrectionsOfOtherNames(t *testing.T) {
	l := english(t)
	b, err := os.ReadFile("/usr/share/dict/propernames")
	if err != nil {
		t.Skip(err)
	}
	names := strings.Fields(string(b))
	pairs, learned := 0, 0
	for i, x := range names {
		for _, y := range names[i+1:] {
			if x[0] != y[0] {
				continue
			}
			pairs++
			for _, term := range corrections("Please ask "+x+" about it.", "Please ask "+y+" about it.", l) {
				learned++
				if len(term.Misheard) > 0 {
					t.Errorf("%s would always be written %s", x, y)
				}
			}
		}
	}
	t.Logf("%d of %d pairs", learned, pairs)
	if learned*200 > pairs {
		t.Errorf("%d of %d pairs of names teach something", learned, pairs)
	}
}

func TestSoundsAlike(t *testing.T) {
	for _, tt := range []struct {
		a, b string
		most float64
		min  float64
	}{
		{"Kovalchik", "Kowalczyk", nameSound, 0},
		{"whales", "Wails", sameSound, 0},
		{"cloud", "Claude", sameSound, 0},
		{"cube cuttle", "kubectl", nameSound, 0},
		{"Marc", "Mark", 0, 0},
		{"Dan", "Don", 1, sameSound},
		{"Maria", "Marie", 1, sameSound},
		{"Austin", "Boston", 1, nameSound},
		{"Redis", "Redux", 1, likeSound},
		{"fast", "quick", 1, looseSound},
		{"", "a", 1, 1},
	} {
		if d, _ := soundsAlike(tt.a, tt.b); d > tt.most || d < tt.min {
			t.Errorf("%s and %s are %.2f apart", tt.a, tt.b, d)
		}
	}
}
