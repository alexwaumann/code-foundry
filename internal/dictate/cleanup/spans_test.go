package cleanup

import (
	"strings"
	"testing"
)

// checkWritten runs write over each said phrase: "" means that it stays as it was heard.
func checkWritten(t *testing.T, write func([]string) (string, bool), want map[string]string) {
	t.Helper()
	for said, w := range want {
		got, ok := write(strings.Fields(said))
		if !ok {
			got = ""
		}
		if got != w {
			t.Errorf("%q is written %q, want %q", said, got, w)
		}
	}
}

func TestNumbers(t *testing.T) {
	checkWritten(t, func(w []string) (string, bool) { return writeNumber(w, "", "") }, map[string]string{
		"eight eight four one": "8841", "four oh one seven": "4017", "twenty four hundred": "2400",
		"two hundred fifty": "250", "one thousand two hundred": "1200", "forty two": "42", "twenty one": "21",
		"three point five": "3.5", "zero point zero five": "0.05",
		"twenty four hundred dollars": "$2,400", "five hundred dollars": "$500",
		"forty two dollars and fifty cents": "$42.50", "twenty euros": "€20", "eighty pounds": "£80",
		"twenty percent": "20%", "three point five percent": "3.5%", "one hundred percent": "100%",
		"seven thirty local": "7:30", "seven thirty pm": "7:30 pm", "seven oh five am": "7:05 am",
		"seven thirty a.m.": "7:30 am", "seven thirty p m": "7:30 pm", "nine o'clock": "9:00", "five pm": "5 pm",
		"twenty first": "21st", "ninth": "9th", "fifty k": "50k",
		"twelve oh eight": "1208", "twenty oh four": "2004", "twelve oh eight pm": "12:08 pm",
		"one million two hundred thousand": "1200000", "three billion dollars": "$3,000,000,000",
		"twenty thirty hours": "20:30", "250": "250", "$500": "$500",

		"hello world": "", "foo dollars": "", "two two hundred": "", "hundred hundred": "", "twenty thirty pm": "",
		// Past 64 bits there is nothing to write.
		strings.Repeat("9", 45) + " dollars": "",
		"9999999999 billion billion":         "",
		"9999999999 billion":                 "9999999999000000000",
		"99999999999 billion":                "",
		"eighteen million billion billion":   "",
		"nineteen forty five":                "",
		"twenty twenty six":                  "",
		"twenty twenty":                      "",
		"ten thirteen":                       "",
	})
}

func TestNumbersInContext(t *testing.T) {
	for _, tc := range []struct{ before, said, after, want string }{
		{"at", "seven thirty", "", "7:30"},
		{"by", "ten thirteen", "", "10:13"},
		{"around", "twenty three thirty", "", "23:30"},
		{"until", "23 59", "", "23:59"},
		{"from", "zero 30", "", "0:30"},
		{"at", "18 05", "", "18:05"},
		{"by", "18 00", "", "18:00"},
		{"", "18 00", "", ""},
		{"", "seven thirty", "pm", "7:30"},
		{"by", "twenty thirty", "", ""}, // a year
		{"by,", "ten thirteen", "", ""}, // another clause
		{"are", "one", "hundred", ""},   // half a number
		{"are", "one", "million", ""},
		{"the", "second", "one", ""},
		{"a", "second", "please", ""},
		{"the", "second", "of", "2nd"},
		{"", "one hundred percent", "", "100%"},
	} {
		got, ok := writeSpan(kindNumber, strings.Fields(tc.said), tc.before, tc.after)
		if !ok {
			got = ""
		}
		if got != tc.want {
			t.Errorf("%q [%s] %q is written %q, want %q", tc.before, tc.said, tc.after, got, tc.want)
		}
	}
}

func TestMeasures(t *testing.T) {
	checkWritten(t, writeMeasure, map[string]string{
		"two hundred fifty milliseconds": "250 milliseconds", "fifty megabytes": "50 MB", "four gigabytes": "4 GB",
		"seventy two degrees fahrenheit": "72 °F", "twenty one degrees celsius": "21 °C", "twelve kilograms": "12 kg",
		"five kilometers": "5 km", "sixty seconds": "60 seconds", "ten minutes": "10 minutes",
		"twenty five milligrams": "25 milligrams", "three point five gigahertz": "3.5 GHz", "one second": "1 second",
		"many milliseconds": "", "five bananas": "", "twenty second": "", "seconds": "",
	})
}

func TestAddresses(t *testing.T) {
	checkWritten(t, writeEmail, map[string]string{
		"john at foo dot com":                      "john@foo.com",
		"priya dot raman at northwind dot io":      "priya.raman@northwind.io",
		"priya.raman at northwind.io":              "priya.raman@northwind.io",
		"alice underscore chen at example dot org": "alice_chen@example.org",
		"ops at northwind.io":                      "ops@northwind.io",
		"meet at noon":                             "",
		"at foo dot com":                           "",
		"be ops at northwind.io":                   "",
		"a at b at foo dot com":                    "",
	})
	checkWritten(t, writeURL, map[string]string{
		"foo dot com slash docs":                                    "foo.com/docs",
		"https colon slash slash docs dot example dot com slash v2": "https://docs.example.com/v2",
		"w w w dot example dot org":                                 "www.example.org",
		"northwind.io slash api forward slash streams":              "northwind.io/api/streams",
		"hello world": "",
	})
}

func TestCode(t *testing.T) {
	checkWritten(t, writeCode, map[string]string{
		"foo underscore bar": "foo_bar", "billing dot t s": "billing.ts", "src slash main dot r s": "src/main.rs",
		"src slash main dot rs": "src/main.rs", "dash dash dry dash run": "--dry-run", "at slash": "@/",
		"at slash components": "@/components", "tilde slash": "~/", "dot dot slash": "../",
		"foo colon colon bar": "foo::bar", "foo slash bar": "foo/bar", "api underscore key": "api_key",
		"dot env": ".env", "dot gitignore": ".gitignore", "dot rs": ".rs",
		"use state": "useState", "use local storage": "useLocalStorage", "get user by id": "getUserById",
		"set state": "setState", "on key down": "onKeyDown", "on click": "onClick", "get userId": "getUserId",
		"camel case foo bar": "fooBar", "camel case tuple variant": "tupleVariant", "camelCase blank fill": "blankFill",
		"lower camel case token count": "tokenCount",
	})
	for _, prose := range []string{
		"single", "blank fill blank file", "blank fill blank file rule", "tuple variant", "tuple variant would be great",
		"tokens rose", "token count", "why did tokens rose rise", "extra slash icon", "weird extra slash icon",
		"slash icon", "extra slash", "slash", "slash command", "forward slash key", "plus button", "look at main",
		"camel case", "camel case identifier", "camel case in typescript", "camel case or snake case", "use camel case",
		"use tuple variant", "on hover", "dot product", "dot products", "vector dot product", "matrix dot products",
		"dot notation", "dot matrix", "dot word", "dot summary", "the dot release",
	} {
		if got, ok := writeCode(strings.Fields(prose)); ok {
			t.Errorf("prose %q is written %q", prose, got)
		}
	}
}

func TestSpansKeepTheMarksAround(t *testing.T) {
	for _, tc := range []struct {
		kind       kind
		said, want string
	}{
		{kindNumber, "(two hundred fifty dollars),", "($250),"},
		{kindEmail, "“ops at northwind.io.”", "“ops@northwind.io.”"},
		{kindCode, "\"foo underscore bar\"", "\"foo_bar\""},
		{kindNumber, "hello,", ""},
	} {
		got, ok := writeSpan(tc.kind, strings.Fields(tc.said), "", "")
		if ok != (tc.want != "") || ok && got != tc.want {
			t.Errorf("%q is written %q (%v), want %q", tc.said, got, ok, tc.want)
		}
	}
}
