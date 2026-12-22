package cleanup

import (
	"encoding/json"
	"maps"
	"strings"
	"testing"
)

// testSettings is a runtime.json with no weights: only a line's own scores and the bias
// given to an edit of the marks decide.
func testSettings(change func(map[string]any)) []byte {
	matrix := func(rows, columns int) [][]float64 {
		m := make([][]float64, rows)
		for i := range m {
			m[i] = make([]float64, columns)
		}
		return m
	}
	decode := map[string]any{"delete_openers": true, "min_punct_edit_prob": 0.5}
	s := map[string]any{
		"schema_version": 3, "max_seq_len": 512, "prefix_tokens": true,
		"action_crf":    map[string]any{"start": make([]float64, 15), "end": make([]float64, 15), "trans": matrix(15, 15)},
		"punct_pair":    map[string]any{"weight": matrix(9, 131), "bias": make([]float64, 9)},
		"decode_by_asr": map[string]any{"qwen3": decode, "apple": decode, "parakeet": decode},
		"schema": map[string]any{"heads": map[string]any{
			"action": actionNames, "punct_edit": punctNames, "case_edit": caseNames, "span": spanNames,
		}},
	}
	if change != nil {
		change(s)
	}
	b, err := json.Marshal(s)
	if err != nil {
		panic(err)
	}
	return b
}

func testConfig(t *testing.T, bias map[int]float32) *config {
	t.Helper()
	c, err := parseConfig(testSettings(nil))
	if err != nil {
		t.Fatal(err)
	}
	for edit, b := range bias {
		c.PunctPair.Bias[edit] = b
	}
	return c
}

// keeping are scores that change nothing.
func keeping(n int) []logits {
	out := make([]logits, n)
	for i := range out {
		out[i] = logits{
			action: make([]float32, widthAction), left: make([]float32, widthPunct), right: make([]float32, widthPunct),
			casing: make([]float32, widthCase), span: make([]float32, widthSpan),
		}
		out[i].action[stateKeep], out[i].casing[caseKeep], out[i].span[0] = 20, 20, 20
	}
	return out
}

func only(head []float32, label int) {
	clear(head)
	head[label] = 20
}

// scored are the scores of a line for the marks before its words: -word is removed as a
// filler, -r word … as one restart, ^word gets a capital, and n: e: u: c: m: start a number,
// an address, a link, code and a measure that goes on over the words after them with a "+".
func scored(text string) (string, []logits) {
	fields := strings.Fields(text)
	scores := keeping(len(fields))
	span := 0
	restart := -1
	for i, w := range fields {
		s := scores[i]
		if rest, ok := strings.CutPrefix(w, "~"); ok {
			w = rest
			if restart < 0 {
				restart = i
			}
			state := stateRestartI
			switch last := i+1 == len(fields) || !strings.HasPrefix(fields[i+1], "~"); {
			case i == restart && last:
				state = stateRestartS
			case i == restart:
				state = stateRestartB
			case last:
				state = stateRestartE
			}
			only(s.action, state)
		} else {
			restart = -1
		}
		if rest, ok := strings.CutPrefix(w, "-"); ok && !strings.HasPrefix(rest, "-") {
			w = rest
			only(s.action, stateFillerS)
		}
		if at := strings.Index("n:e:u:c:m:", w[:min(2, len(w))]); at >= 0 && len(w) > 2 && w[1] == ':' {
			w, span = w[2:], at+1
			only(s.span, span)
		} else if rest, ok := strings.CutPrefix(w, "+"); ok {
			w = rest
			only(s.span, span+1)
		}
		if rest, ok := strings.CutPrefix(w, "^"); ok {
			w = rest
			only(s.casing, caseCapFirst)
		}
		fields[i] = w
	}
	return strings.Join(fields, " "), scores
}

func decoded(t *testing.T, line string, scores []logits, c *config, from Recognizer) (string, Removed) {
	t.Helper()
	got, removed, err := decodeLine(cut(line), scores, c, from, Terms{})
	if err != nil {
		t.Fatal(err)
	}
	return got, removed
}

func TestConfigRefused(t *testing.T) {
	c := testConfig(t, nil)
	if d := c.DecodeByRecognizer[Qwen3]; d.MinNonseamPunctEdit != 0.85 || d.MinPunctEdit != 0.5 || !d.WriteNumbersAndCodes {
		t.Errorf("the defaults of what is left out: %+v", d)
	}
	for name, change := range map[string]func(map[string]any){
		"another schema": func(s map[string]any) { s["schema_version"] = 4 },
		"no room":        func(s map[string]any) { s["max_seq_len"] = 2 },
		"no prefix":      func(s map[string]any) { s["prefix_tokens"] = false },
		"other weights":  func(s map[string]any) { s["punct_pair"] = map[string]any{"weight": [][]float64{{1}}} },
		"other CRF":      func(s map[string]any) { s["action_crf"] = map[string]any{"start": []float64{1}} },
		"a threshold over 1": func(s map[string]any) {
			s["decode_by_asr"].(map[string]any)["apple"] = map[string]any{"min_span_prob": 1.1}
		},
		"a recogniser gone": func(s map[string]any) { delete(s["decode_by_asr"].(map[string]any), "parakeet") },
		"another label": func(s map[string]any) {
			heads := maps.Clone(s["schema"].(map[string]any)["heads"].(map[string]any))
			heads["action"] = append([]string{"KEEP", "DELETE_OPENER"}, actionNames[2:]...)
			s["schema"] = map[string]any{"heads": heads}
		},
	} {
		if _, err := parseConfig(testSettings(change)); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestReadLogits(t *testing.T) {
	var heads [5][]float32
	for i, w := range HeadWidths {
		heads[i] = make([]float32, 2*w)
	}
	if got, err := readLogits(heads, 2); err != nil || len(got) != 2 {
		t.Errorf("%d, %v", len(got), err)
	}
	if _, err := readLogits(heads, 3); err == nil {
		t.Error("a short head is accepted")
	}
	heads[0][3] = float32(never)
	if _, err := readLogits(heads, 2); err == nil {
		t.Error("an infinite score is accepted")
	}
}

func TestKeptLineIsUntouched(t *testing.T) {
	c := testConfig(t, map[int]float32{punctKeep: 20})
	for _, line := range []string{
		"  So—um—the “useState”\t", "中文 and English。", "--no-verify  https://x.test/a--b", "“hi,” she said.",
	} {
		for _, from := range []Recognizer{Qwen3, Apple, Parakeet} {
			if got, _ := decoded(t, line, keeping(len(cut(line).items)), c, from); got != line {
				t.Errorf("%s: %q became %q", from, line, got)
			}
		}
	}
}

func TestDecode(t *testing.T) {
	keepMarks := map[int]float32{punctKeep: 20}
	for name, tc := range map[string]struct {
		line string // as scored reads it
		bias map[int]float32
		from Recognizer // default Qwen3
		want string
	}{
		"the mark goes with the filler":      {"We can, -uh, ship", map[int]float32{punctStrip: 20}, "", "We can ship"},
		"but none after code":                {"useState -uh, works", map[int]float32{punctPeriod: 20}, "", "useState works"},
		"the full stop moves":                {"Ship it, -uh.", map[int]float32{punctPeriod: 20}, "", "Ship it."},
		"a colon is not Qwen's to add":       {"Ship it, -uh.", map[int]float32{punctColon: 40}, "", "Ship it,"},
		"Parakeet's gaps get marks":          {"We can, ship", map[int]float32{punctPeriod: 20}, Parakeet, "We. can, ship."},
		"Qwen's do not":                      {"plain words stay", map[int]float32{punctPeriod: 20}, "", "plain words stay"},
		"a protected word keeps its restart": {"~I ~useState now", nil, "", "I useState now"},
		"a number before a filler":           {"n:two +hundred -uh.", map[int]float32{punctPeriod: 20}, "", "200."},
		"not half a number":                  {"n:two -+hundred -uh.", keepMarks, "", "two"},
		"no layout at the end":               {"hello -uh", map[int]float32{punctNewline: 30}, Parakeet, "hello"},
		"nor a bullet":                       {"hello -uh", map[int]float32{punctBullet: 30}, Parakeet, "hello"},
		"a bullet between":                   {"hello there", map[int]float32{punctBullet: 30}, Parakeet, "hello there"},

		"an identifier":     {"c:^use +state", nil, "", "useState"},
		"an address":        {"e:^priya +at +example +dot +com", nil, "", "priya@example.com"},
		"an underscore":     {"c:foo +underscore +bar", nil, "", "foo_bar"},
		"a path in a line":  {"edit c:src +slash +main +dot +rs", keepMarks, "", "edit src/main.rs"},
		"said camel case":   {"call c:camel +case +tuple +variant", keepMarks, "", "call tupleVariant"},
		"prose tagged code": {"why did c:tokens +rose rise?", keepMarks, "", "why did tokens rose rise?"},
		"a slash talked of": {"weird c:extra +slash +icon", keepMarks, "", "weird extra slash icon"},
		"two numbers":       {"Schema migration, n:ten +thirteen.", keepMarks, "", "Schema migration, ten thirteen."},
		"a time":            {"Meet at n:ten +thirteen.", keepMarks, "", "Meet at 10:13."},
		"part of a number":  {"you are n:one hundred percent sure", keepMarks, "", "you are one hundred percent sure"},
		"all of it":         {"you are n:one +hundred +percent sure", keepMarks, "", "you are 100% sure"},
		"the second one":    {"Whereas the n:second one works", keepMarks, "", "Whereas the second one works"},
		"a dot product":     {"Multiply by c:vector +dot +product.", keepMarks, "", "Multiply by vector dot product."},
		"a dotfile":         {"Load c:dot +env first", keepMarks, "", "Load .env first"},
		"a clock":           {"at 1800 and from 9 to 17, 30 local", keepMarks, "", "at 18:00 and from 9:00 to 17:30 local"},
		"a measure":         {"use m:fifty +megabytes, then", keepMarks, "", "use 50 MB, then"},
		"a link":            {"open u:foo +dot +com +slash +docs", keepMarks, "", "open foo.com/docs"},

		"the capital moves on":        {"-Like look at the diff.", keepMarks, "", "Look at the diff."},
		"over two words":              {"~I ~mean, you should check that.", keepMarks, "", "You should check that."},
		"there was none":              {"-like look at the diff.", keepMarks, "", "look at the diff."},
		"code has its own":            {"-Like useState is better.", keepMarks, "", "useState is better."},
		"names, too":                  {"-Like iPhone builds pass.", keepMarks, "", "iPhone builds pass."},
		"a path":                      {"-Like src/main.rs failed.", keepMarks, "", "src/main.rs failed."},
		"commands":                    {"-Um, git status.", keepMarks, "", "git status."},
		"a command's name in prose":   {"-Um, git history matters.", keepMarks, "", "Git history matters."},
		"a stutter's":                 {"-uh, ~Can ~you can you check this?", keepMarks, "", "Can you check this?"},
		"from a quote":                {"-“Um,” sort of walk through it.", keepMarks, "", "Sort of walk through it."},
		"in a second sentence":        {"Close the handle. -Sorry, make that a helper.", keepMarks, "", "Close the handle. Make that a helper."},
		"no capital after a comma":    {"Okay, ^should we deploy?", keepMarks, "", "Okay, should we deploy?"},
		"nor inside a clause":         {"on our page ^we see metrics", keepMarks, "", "on our page we see metrics"},
		"a capital after a full stop": {"First sentence. ^next sentence.", keepMarks, "", "First sentence. Next sentence."},
		"after a question":            {"Ready? ^let's ship.", keepMarks, "", "Ready? Let's ship."},
		"after a colon":               {"Note: ^check the output.", keepMarks, "", "Note: Check the output."},
	} {
		t.Run(name, func(t *testing.T) {
			line, scores := scored(tc.line)
			from := tc.from
			if from == "" {
				from = Qwen3
			}
			if got, _ := decoded(t, line, scores, testConfig(t, tc.bias), from); strings.TrimRight(got, " ") != tc.want {
				t.Errorf("%q became %q, want %q", line, got, tc.want)
			}
		})
	}
}

func TestDecodeCounts(t *testing.T) {
	line, scores := scored("-Um, ~we ~should we should ship ~the ~useState now")
	got, removed := decoded(t, line, scores, testConfig(t, map[int]float32{punctKeep: 20}), Qwen3)
	if want := (Removed{Fillers: 1, Restarts: 2, Kept: 2}); removed != want || got != "We should ship the useState now" {
		t.Errorf("%q, %+v", got, removed)
	}
	if _, _, err := decodeLine(cut("one two"), keeping(1), testConfig(t, nil), Qwen3, Terms{}); err == nil {
		t.Error("scores for another number of words are accepted")
	}
}

// Marks the recogniser wrote are edited where no word was removed, too, but only when the
// model is surer.
func TestWrittenMarksAreRepaired(t *testing.T) {
	for _, from := range []Recognizer{Qwen3, Apple} {
		for _, tc := range []struct {
			line       string
			edit       int
			at, casing int
			want       string
		}{
			{"It runs. For an hour", punctStrip, 2, caseLowerFirst, "It runs for an hour"},
			{"An hour, maybe later", punctPeriod, 2, caseCapFirst, "An hour. Maybe later"},
			{"It runs. for an hour", punctComma, 0, caseKeep, "It runs, for an hour"},
		} {
			scores := keeping(len(strings.Fields(tc.line)))
			only(scores[tc.at].casing, tc.casing)
			if got, _ := decoded(t, tc.line, scores, testConfig(t, map[int]float32{tc.edit: 20}), from); got != tc.want {
				t.Errorf("%s: %q became %q, want %q", from, tc.line, got, tc.want)
			}
			unsure := testConfig(t, map[int]float32{tc.edit: 2})
			if got, _ := decoded(t, tc.line, keeping(len(scores)), unsure, from); got != tc.line {
				t.Errorf("%s: %q became %q though the model was not sure", from, tc.line, got)
			}
		}
	}
}

func TestMarksOfCodeAreLocked(t *testing.T) {
	for word, want := range map[string]string{
		"1800,": "1800?", "2026.": "2026?", "3.14,": "3.14,", "v3.6,": "v3.6,", "useState,": "useState,",
		"main.rs,": "main.rs,", "a_b,": "a_b,", "a-b,": "a-b,", "x@y.test,": "x@y.test,",
	} {
		line, scores := scored(word + " -uh")
		if got, _ := decoded(t, line, scores, testConfig(t, map[int]float32{punctQuestion: 20}), Qwen3); strings.TrimSpace(got) != want {
			t.Errorf("%q became %q, want %q", word, got, want)
		}
	}
	line := "中文。"
	if got, _ := decoded(t, line, keeping(3), testConfig(t, map[int]float32{punctPeriod: 30}), Parakeet); got != line {
		t.Errorf("%q became %q", line, got)
	}
}

// An unsure span is left alone though its grammar would read it.
func TestUnsureSpanStays(t *testing.T) {
	line, scores := scored("call use state")
	for i, labels := range map[int][2]float32{1: {1, 0.8}, 2: {0.8, 1.1}} {
		for j := range scores[i].span {
			scores[i].span[j] = -20
		}
		scores[i].span[0], scores[i].span[6+i] = labels[0], labels[1]
	}
	c := testConfig(t, map[int]float32{punctKeep: 20})
	if got, _ := decoded(t, line, scores, c, Qwen3); got != line {
		t.Errorf("%q became %q", line, got)
	}
}

// No sentence is made to end in an article, or in a preposition before a verb.
func TestNoSentenceEndsDangling(t *testing.T) {
	for _, tc := range []struct {
		line     string
		at, edit int
		want     string
	}{
		{"shouldn't we use the don't we have", 3, punctQuestion, "shouldn't we use the don't we have"},
		{"what are the i cannot tell", 2, punctQuestion, "what are the i cannot tell"},
		{"pick a do not skip", 1, punctPeriod, "pick a do not skip"},
		{"Option A next step", 1, punctPeriod, "Option A. next step"},
		{"are we ready for did you check", 3, punctQuestion, "are we ready for did you check"},
		{"what is this used for can we remove it", 4, punctQuestion, "what is this used for? can we remove it"},
	} {
		c := testConfig(t, map[int]float32{punctKeep: 20})
		c.PunctPair.Weight[tc.edit][0] = 40
		scores := keeping(len(strings.Fields(tc.line)))
		scores[tc.at].left[0] = 1
		if got, _ := decoded(t, tc.line, scores, c, Parakeet); got != tc.want {
			t.Errorf("%q became %q, want %q", tc.line, got, tc.want)
		}
	}
}

func TestRepunctuateAndRecase(t *testing.T) {
	for _, tc := range []struct {
		word, gap     string
		edit          int
		next          string
		want, wantGap string
	}{
		{"can,”", " ", punctStrip, "ship", "can”", " "},
		{"So", "—", punctStrip, "the", "So", " "},
		{"甲", "—", punctStrip, "乙", "甲", ""},
		{"list", " ", punctBullet, "one", "list", "\n- "},
	} {
		if got, gap := repunctuate(tc.word, tc.gap, tc.edit, tc.next, false); got != tc.want || gap != tc.wantGap {
			t.Errorf("%q%q became %q%q", tc.word, tc.gap, got, gap)
		}
	}
	for _, tc := range []struct {
		word string
		edit int
		want string
	}{
		{"useState", caseCapFirst, "UseState"}, {"IPhone", caseLowerFirst, "iPhone"},
		{"“hello”", caseCapFirst, "“hello”"}, {"api", caseAllCaps, "API"},
	} {
		if got := recase(tc.word, tc.edit); got != tc.want {
			t.Errorf("recase(%q) = %q", tc.word, got)
		}
	}
}

// A term is written as it was heard, whatever the model takes it for.
func TestTermsAreNotRewritten(t *testing.T) {
	c := testConfig(t, nil)
	for name, tc := range map[string]struct {
		line, want, plain string
		terms             []string
	}{
		"a number":               {"ask n:Ten about it", "ask Ten about it", "ask 10 about it", []string{"Ten"}},
		"in a longer number":     {"n:twenty +seven files", "twenty seven files", "27 files", []string{"Seven"}},
		"a capital":              {"^worktree is slow", "worktree is slow", "Worktree is slow", []string{"worktree"}},
		"a number beside a term": {"n:ten Wails apps", "10 Wails apps", "10 Wails apps", []string{"Wails"}},
	} {
		t.Run(name, func(t *testing.T) {
			line, scores := scored(tc.line)
			for want, terms := range map[string]Terms{tc.want: NewTerms(tc.terms), tc.plain: {}} {
				got, _, err := decodeLine(cut(line), scores, c, Whisper, terms)
				if err != nil || got != want {
					t.Errorf("with %d terms: %q, %v; want %q", len(terms.words), got, err, want)
				}
			}
		})
	}
}
