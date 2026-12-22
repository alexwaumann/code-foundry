package settingvalue

import (
	"slices"
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

const (
	text = v1.SettingType_SETTING_TYPE_STRING
	list = v1.SettingType_SETTING_TYPE_LIST
)

func TestLists(t *testing.T) {
	for _, items := range [][]string{{}, {"a"}, {"a b", `"c" \ <d> & é`}} {
		got, err := DecodeList(EncodeList(items))
		if err != nil || !slices.Equal(got, items) {
			t.Errorf("%q comes back as %q, %v", items, got, err)
		}
	}
	if got := EncodeList(nil); got != "[]" {
		t.Errorf("no items are %s", got)
	}
	for _, bad := range []string{"", "a, b", "null", `"a"`, "[1]", `["a"`} {
		if got, err := DecodeList(bad); err == nil {
			t.Errorf("%q reads as %q", bad, got)
		}
	}
}

func TestParseTyped(t *testing.T) {
	for _, tt := range []struct {
		name string
		t    v1.SettingType
		in   string
		want string // "" for a refusal
	}{
		{"text", text, "a, b", "a, b"},
		{"a number is the store's to check", v1.SettingType_SETTING_TYPE_INT, "x", "x"},
		{"no text", text, "", ""},
		{"commas", list, " a b ,, c,", `["a b","c"]`},
		{"lines, as a page's array comes", list, "a\nb", `["a","b"]`},
		{"one item", list, "a", `["a"]`},
		{"an empty list", list, "", "[]"},
		{"none is an item", list, "none", `["none"]`},
		{"a pattern with brackets", list, "[Mm]akefile", `["[Mm]akefile"]`},
		{"json", list, `["a","b"]`, ""},
		{"empty json", list, "[]", ""},
	} {
		got, err := ParseTyped(tt.t, tt.in)
		if got != tt.want || (err != nil) != (tt.want == "") {
			t.Errorf("%s: %q, %v; want %q", tt.name, got, err, tt.want)
		}
		if err == nil && tt.t == list {
			if again, err := ParseTyped(tt.t, Typed(tt.t, got)); err != nil || again != got {
				t.Errorf("%s: %q is written %q, which reads as %q, %v", tt.name, got, Typed(tt.t, got), again, err)
			}
		}
	}
}

func TestPublic(t *testing.T) {
	for _, tt := range []struct {
		t        v1.SettingType
		in, want string
	}{
		{v1.SettingType_SETTING_TYPE_INT, "0", "0"},
		{v1.SettingType_SETTING_TYPE_INT, "15", "15"},
		{v1.SettingType_SETTING_TYPE_INT, "", `""`},
		{v1.SettingType_SETTING_TYPE_BOOL, "true", "true"},
		{v1.SettingType_SETTING_TYPE_BOOL, "yes", `"yes"`},
		{list, `["a", "<b>"]`, `["a","<b>"]`},
		{list, "[]", "[]"},
		{v1.SettingType_SETTING_TYPE_ENUM, "15", `"15"`},
		{text, `<a & "b">`, `"<a & \"b\">"`},
		{text, "", `""`},
	} {
		if got := string(Public(tt.t, tt.in)); got != tt.want {
			t.Errorf("%s %q is %s, want %s", tt.t, tt.in, got, tt.want)
		}
	}
}
