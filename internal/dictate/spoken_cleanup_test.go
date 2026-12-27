package dictate

import (
	"context"
	"testing"
)

type wording struct{ in, want string }

func checkWritten(t *testing.T, spoken Spoken, tests []wording) {
	t.Helper()
	for _, tt := range tests {
		t.Run(tt.in, func(t *testing.T) {
			if got := written(spoken, tt.in); got != tt.want {
				t.Errorf("got %q, want %q", got, tt.want)
			}
		})
	}
}

// The inputs marked "Whisper" are what the model wrote for those words said aloud.

func TestSpokenMarks(t *testing.T) {
	checkWritten(t, Spoken{Formatting: true}, []wording{
		// Whisper: with its own mark, none, or both.
		{"Is the build ready question mark can you check?", "Is the build ready? Can you check?"},
		{"Is the build ready? Question mark. Can you check?", "Is the build ready? Can you check?"},
		{"What about the tests? Question mark they were read.", "What about the tests? They were read."},
		{"We shipped exclamation mark.", "We shipped!"},
		{"We shipped it! Exclamation point.", "We shipped it!"},
		{"That's great exclamation point thank you.", "That's great! Thank you."},
		{"Exclamation mark.", "!"},

		{"is it done, question mark?", "is it done?"},
		{"Done... question mark", "Done?"},
		{"what question mark question mark", "what??"},
		{"what question mark exclamation mark okay", "what?! Okay"},
		{"is it done question mark new line next", "is it done?\nnext"},
		{"he said open quote why question mark close quote and left", `he said "why?" and left`},
		{`is it question mark "maybe" it is`, `is it? "Maybe" it is`},
		{"(is it question mark) yes", "(is it?) yes"},
		{"Is this a good idea question mark", "Is this a good idea?"},
		{"does it run question mark npm says so", "does it run? Npm says so"},

		// Talked about. Whisper, the first seven.
		{"Can you put a question mark after the title?", "Can you put a question mark after the title?"},
		{"There's a big question mark over the project.", "There's a big question mark over the project."},
		{"There is a big question mark.", "There is a big question mark."},
		{"Add a question mark and an exclamation point to the regex.", "Add a question mark and an exclamation point to the regex."},
		{"the comma, the question mark, and the exclamation mark.", "the comma, the question mark, and the exclamation mark."},
		{"Use an exclamation mark sparingly.", "Use an exclamation mark sparingly."},
		{"Does the parser handle the question mark operator?", "Does the parser handle the question mark operator?"},
		{"Either comma, question mark, or period works.", "Either comma, question mark, or period works."},
		{`the character "question mark"`, `the character "question mark"`},
		{"question marks everywhere", "question marks everywhere"},
		{"a question, mark it", "a question, mark it"},
	})
}

func TestSpokenFillers(t *testing.T) {
	checkWritten(t, Spoken{CleanUp: true}, []wording{
		// Whisper.
		{"Um so I think we should rebase first.", "So I think we should rebase first."},
		{"So, um, we should go.", "So we should go."},
		{"Uh, can you look at the logs?", "Can you look at the logs?"},
		{"Um maybe er we could wait.", "Maybe we could wait."},
		{"I went to, um, Paris last week.", "I went to Paris last week."},
		{"It was, uh, fine.", "It was fine."},
		{"We should, uh, retry the, um, upload.", "We should retry the upload."},
		{"Um.", ""},
		{"Um,", ""},
		{"Uh, um...", ""},

		{"The build failed, um, we reverted it.", "The build failed, we reverted it."},
		{"I think, um.", "I think."},
		{"Is it done, uh?", "Is it done?"},
		{"Well umm... maybe", "Well maybe"},
		{"Hello. Uh, we left. Uhm. Then", "Hello. We left. Then"},
		{"Hello. Um.", "Hello."},
		{"(um, aside)", "(aside)"},
		{"we left um. Then came back", "we left. Then came back"},

		// Words, or fillers that are talked about.
		{"The umbrella hit the drum.", "The umbrella hit the drum."},
		{"Uh-huh, take him to the ER.", "Uh-huh, take him to the ER."},
		{"Uh oh, that broke the build.", "Uh oh, that broke the build."},
		{"Ah, I see what you mean.", "Ah, I see what you mean."},
		{"Hmm, that is odd.", "Hmm, that is odd."},
		{"To err is human.", "To err is human."},
		{"It removes um and uh.", "It removes um and uh."},
		{`The word "um" stays.`, `The word "um" stays.`},
	})
	// A line break that is left is the user's.
	if got := written(Spoken{CleanUp: true, Formatting: true}, "Um. New line. Uh."); got != "\n" {
		t.Errorf("got %q", got)
	}
	if got := written(Spoken{CleanUp: true, Formatting: true}, "First. New line. Um, second"); got != "First.\nSecond" {
		t.Errorf("got %q", got)
	}
}

func TestSpokenStutters(t *testing.T) {
	checkWritten(t, Spoken{CleanUp: true}, []wording{
		// Whisper.
		{"We we should should merge it.", "We should merge it."},
		{"And and then we left.", "And then we left."},
		{"I, I think it works.", "I think it works."},
		{"I... I think it works.", "I think it works."},
		{"The um the cache is stale.", "The cache is stale."},
		{"I um I don't know.", "I don't know."},

		{"the the the build", "the build"},
		{"check the, the design", "check the design"},
		{"check the... The design", "check the design"},

		// Meant. Whisper, the first six.
		{"I think that that is fine.", "I think that that is fine."},
		{"He had had enough.", "He had had enough."},
		{"It's very very slow.", "It's very very slow."},
		{"Bye bye for now.", "Bye bye for now."},
		{"No no don't do that.", "No no don't do that."},
		{"I want to, to be honest, leave.", "I want to, to be honest, leave."},
		{"I told you you should log in in time.", "I told you you should log in in time."},
		{"what it is is a mistake", "what it is is a mistake"},
		{"I was thinking of of course", "I was thinking of of course"},
		{"Nor I, I am sure.", "Nor I, I am sure."},
		{"press a, a menu opens", "press a, a menu opens"},
		{"the The Hague office", "the The Hague office"},
		{"An A a few times", "An A a few times"},
		{"the\nthe", "the\nthe"},
	})
}

func TestSpokenCode(t *testing.T) {
	checkWritten(t, Spoken{CleanUp: true}, []wording{
		// Whisper.
		{"dash dash dry dash run.", "--dry-run"},
		{"Run it with dash dash dry dash run.", "Run it with --dry-run."},
		{"git push dash dash force dash with dash lease", "git push --force-with-lease"},
		{"Pass dash dash verbose to the script.", "Pass --verbose to the script."},
		{"Pass dash dash. Dry dash run.", "Pass --dry-run."},
		{"Run bun test dash dash watch and dash dash coverage.", "Run bun test --watch and --coverage."},
		{"Open src slash main dot rs.", "Open src/main.rs."},
		{"Source slash main dot rs", "source/main.rs"},
		{"Look at internal slash dictate slash spoken dot go.", "Look at internal/dictate/spoken.go."},
		{"Look at source slash main dot rs and fix it.", "Look at source/main.rs and fix it."},
		{"Camel case foo bar.", "fooBar"},
		{"Name it Camel Case Foo Bar.", "Name it fooBar."},
		{"Rename it to camelcase get username and run the tests.", "Rename it to getUsername and run the tests."},
		{"Use camelCaseGetUserById for the function.", "Use getUserById for the function."},
		{"Call it SnakeCaseMaxRetryCount.", "Call it max_retry_count."},
		{"Snake Case User ID", "user_id"},
		{"Kebab case my component.", "Kebab case my component."}, // or "I kebab case my names"
		{"In Kebab Case User Settings page.", "In user-settings-page."},
		{"Pascal Case User Profile.", "UserProfile"},
		{"Constant case max retries.", "MAX_RETRIES"},
		{"Snake Case User Account and Camel Case User Account.", "user_account and userAccount."},
		{"Foo colon colon bar.", "foo::bar"},
		{"Use std colon colon vector.", "Use std::vector."},
		{"Call string colon colon from in main.", "Call string::from in main."},
		{"The class is app colon colon models colon colon user.", "The class is app::models::user."},

		// Whisper may write the last dot of a path itself.
		{"open src slash main.rs", "open src/main.rs"},
		{"src slash types dot d dot ts", "src/types.d.ts"},
		{"src slash user dash card dot tsx", "src/user-card.tsx"},
		{"use camel case get user by id here", "use getUserByIdHere"},
		{"dash dash dry dash run dash dash force", "--dry-run --force"},

		// Prose. Whisper, the first four.
		{"A mad dash to the store.", "A mad dash to the store."},
		{"I'll slash the budget.", "I'll slash the budget."},
		{"the dot com era.", "the dot com era."},
		{"Camel case is better than snake case.", "Camel case is better than snake case."},
		{"Use snake case names in the database.", "Use snake case names in the database."},
		{"We prefer camel case variable names.", "We prefer camel case variable names."},
		{"Convert the keys to snake case please.", "Convert the keys to snake case please."},
		{"I think camel case reads better.", "I think camel case reads better."},
		{"Our camel case rule only applies here.", "Our camel case rule only applies here."},
		{"Switch to kebab case next week.", "Switch to kebab case next week."},
		{"It is camelCase, like every other field.", "It is camelCase, like every other field."},
		{"snake case user account table row count limit", "snake case user account table row count limit"},
		{"Dash dash is how a long flag starts.", "Dash dash is how a long flag starts."},
		{"It ends in dash dash. Then the name.", "It ends in dash dash. Then the name."},
		{"dash dash dot is G", "dash dash dot is G"},
		{"The colon colon operator", "The colon colon operator"},
		{"slash prices and slash costs", "slash prices and slash costs"},
		{"and slash or in the contract", "and slash or in the contract"},

		// A guess, so the clean-up model's.
		{"my underscore variable", "my underscore variable"},
		{"Use dash V for verbose.", "Use dash V for verbose."},
		{"Go to example.com slash docs.", "Go to example.com slash docs."},
		{"at slash components slash button", "at slash components slash button"},
		{"Email me at john.smith at gmail.com.", "Email me at john.smith at gmail.com."},
	})
}

// The steps together, in their order, with everything on.
func TestPipeline(t *testing.T) {
	all := Spoken{CleanUp: true, Formatting: true, Symbols: true}
	checkWritten(t, all, []wording{
		// Fillers go before code looks for its words.
		{"Um, run it with dash dash uh dry dash run question mark", "Run it with --dry-run?"},
		// A command ends what a later step reads.
		{"Name it camel case foo bar new line then the the tests", "Name it fooBar\nthen the tests"},
		{"He said open quote snake case user id close quote um and left", `He said "user_id" and left`},
		// Code goes before symbols, which would write "foo:: bar" and "src/main dot rs".
		{"foo colon colon bar comma then src slash main dot rs", "foo::bar, then src/main.rs"},
		{"my underscore variable", "my_variable"},
	})
	checkWritten(t, Spoken{}, []wording{
		{"Um, the the dash dash force question mark new line", "Um, the the dash dash force question mark new line"},
	})
}

func TestPipelineModel(t *testing.T) {
	const said = "Um, wait five no six ms new line dash dash force"
	var asked []string
	answer := func(cleaned string, ok bool) CleanUpModel {
		return func(ctx context.Context, phrase string, _ []string) (string, bool) {
			if _, bounded := ctx.Deadline(); !bounded {
				t.Error("the model has no deadline")
			}
			asked = append(asked, phrase)
			return cleaned, ok
		}
	}
	on := Spoken{CleanUp: true, Formatting: true}
	tests := []struct {
		name  string
		p     Pipeline
		asked int
		want  string
	}{
		{"no model", Pipeline{Spoken: on}, 0, "Wait five no six ms\n--force"},
		{"no answer", Pipeline{Spoken: on, Model: answer("half an ans", false)}, 1, "Wait five no six ms\n--force"},
		{"answer", Pipeline{Spoken: on, Model: answer("Wait 6 ms\n--force", true)}, 1, "Wait 6 ms\n--force"},
		{"nothing left", Pipeline{Spoken: on, Model: answer("", true)}, 1, ""},
		{"switched off", Pipeline{Spoken: Spoken{Formatting: true}, Model: answer("no", true)}, 0, "Um, wait five no six ms\ndash dash force"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			asked = nil
			if got := tt.p.Apply(context.Background(), said, ""); got != tt.want {
				t.Errorf("got %q, want %q", got, tt.want)
			}
			if len(asked) != tt.asked {
				t.Errorf("asked %q", asked)
			}
			for _, a := range asked {
				if a != "Wait five no six ms\n--force" {
					t.Errorf("asked %q", a)
				}
			}
		})
	}
}

// The model starts every phrase as a sentence. One that goes on with the last one stays small.
func TestModelKeepsStart(t *testing.T) {
	tests := []struct{ said, cleaned, want string }{
		{"and then we, we left", "And then we left", "and then we left"},
		{"so, like, open it", "Open it", "Open it"},
		{"Priya.Raman at northwind.io", "priya.raman@northwind.io", "priya.raman@northwind.io"},
		{"first line\nsecond line", "First line\nSecond line", "first line\nsecond line"},
		{"And then we left", "And then we left", "And then we left"},
		{"\"yes\" they said", "\"Yes\" they said", "\"yes\" they said"},
	}
	for _, tt := range tests {
		p := Pipeline{Spoken: Spoken{CleanUp: true}, Model: func(context.Context, string, []string) (string, bool) { return tt.cleaned, true }}
		if got := p.Apply(context.Background(), tt.said, ""); got != tt.want {
			t.Errorf("%q cleaned to %q: got %q, want %q", tt.said, tt.cleaned, got, tt.want)
		}
	}
}

// Any order of the words the steps look for is written without a panic, and with every step
// off nothing changes.
func FuzzPipeline(f *testing.F) {
	for _, said := range []string{
		"um dash dash dash dot rs. Question mark question mark, um",
		"camel case camelCaseGet colon colon colon a slash b dot dot go",
		"\"um\" the... The, I I new line uh\n exclamation point?!",
		"\xff dash dash \xff", "’’ . um", "",
		"misheard question mark dash dash .NET comma um um new line cinema The The the",
	} {
		f.Add(said, "Is it?")
	}
	terms := NewVocabulary([]Term{
		{Spell: "Camel Case Studio", Misheard: []string{"misheard", "um um"}}, {Spell: "Dash Dash"}, {Spell: "dash"},
		{Spell: ".NET"}, {Spell: "New Line Cinema"}, {Spell: "The The"}, {Spell: "Question Mark"}, {Spell: "a"},
	})
	f.Fuzz(func(t *testing.T, said, before string) {
		for _, v := range []*Vocabulary{nil, terms} {
			Pipeline{Spoken: Spoken{CleanUp: true, Formatting: true, Symbols: true}, Vocabulary: v}.Apply(context.Background(), said, before)
		}
		if got := (Pipeline{}).Apply(context.Background(), said, before); got != said {
			t.Errorf("got %q, want %q", got, said)
		}
	})
}

// After a pause a mark is a phrase of its own, and Whisper has often written it already.
func TestMarkAfterPause(t *testing.T) {
	tests := []struct{ before, said, want string }{
		{"Is it done?", "question mark", ""},
		{"Is it done?", "Question mark. Then ship it.", "Then ship it."},
		{"Is it done", "Question mark.", "?"},
		{"We shipped it.", "Exclamation mark.", "!"},
		{"Is it done?", "Exclamation mark.", "!"},
		{"", "Question mark.", "?"},
	}
	for _, tt := range tests {
		t.Run(tt.before+"|"+tt.said, func(t *testing.T) {
			p := Pipeline{Spoken: Spoken{Formatting: true}}
			if got := p.Apply(context.Background(), tt.said, tt.before); got != tt.want {
				t.Errorf("got %q, want %q", got, tt.want)
			}
		})
	}
}
