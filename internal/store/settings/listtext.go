package settings

import (
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/settingvalue"
)

// listText is how the settings file has a List field: as the one text it was before lists had
// a type, so that an app from before then reads what this one writes. A TOML array of the
// items reads too, as it always did (docs/notes/settings-json-values.md).
type listText struct {
	// spaces: white space separates items too, not only commas.
	spaces bool
	// joiner goes between the items the app writes.
	joiner string
	// none: the word none is the empty list. An empty text or array is an unset one.
	none bool
}

// noItems is the file's word for a list without items (listText.none).
const noItems = "none"

// decode is a file's text as the field's value: "" for an unset one.
func (l listText) decode(text string) string {
	if text == "" {
		return ""
	}
	if l.none && strings.EqualFold(strings.TrimSpace(text), noItems) {
		return settingvalue.EncodeList(nil)
	}
	items := strings.FieldsFunc(text, func(r rune) bool {
		return r == ',' || l.spaces && strings.ContainsRune(" \t\r\n", r)
	})
	for i := range items {
		items[i] = strings.TrimSpace(items[i])
	}
	return settingvalue.EncodeList(slices.DeleteFunc(items, func(item string) bool { return item == "" }))
}

// encode is the text that decode reads as items.
func (l listText) encode(items []string) string {
	if len(items) == 0 && l.none {
		return noItems
	}
	return strings.Join(items, l.joiner)
}

// holds says why the file cannot have items, whose text would read as others.
func (l listText) holds(items []string) error {
	if len(items) == 0 || l.decode(l.encode(items)) == settingvalue.EncodeList(items) {
		return nil
	}
	if len(items) == 1 && strings.EqualFold(items[0], noItems) {
		return fmt.Errorf("%q cannot be the only item: the settings file has it for an empty list", items[0])
	}
	if l.spaces {
		return errors.New("an item has a comma or a space, which separate items")
	}
	return errors.New("an item has a comma, which separates items")
}

// unset reports whether an empty list is the same as none given, since the file cannot say
// it. The default of such a list is empty, or its check refuses an empty one.
func (l listText) unset(items string) bool { return !l.none && items == settingvalue.EncodeList(nil) }

// describe says in the file's comments how to write the list by hand.
func (l listText) describe() string {
	out := "A list, with commas between its items."
	if l.spaces {
		out = "A list, with commas or spaces between its items."
	}
	if l.none {
		out += ` "` + noItems + `" is an empty one.`
	}
	return out
}
