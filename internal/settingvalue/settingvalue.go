// Package settingvalue turns the value of a setting from one of its forms into another. Inside
// the app a value travels as text, encoded by the setting's type (SettingsService): a list is a
// JSON array of strings there, so that the empty text still means the default. A person writes a
// list with commas between its items (ParseTyped, Typed), and the public contract gives every
// value as JSON (Public).
package settingvalue

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// EncodeList is a list as the text it travels as: ["a","b"], and [] for an empty one.
func EncodeList(items []string) string {
	if len(items) == 0 {
		return "[]"
	}
	return encode(items)
}

// DecodeList reads EncodeList's text.
func DecodeList(text string) ([]string, error) {
	var items []string
	if err := json.Unmarshal([]byte(text), &items); err != nil || items == nil {
		return nil, fmt.Errorf("want a list, got %q", text)
	}
	return items, nil
}

// Split is the items of a list that a person wrote: what is between the commas or line breaks,
// without the space around it and without blanks.
func Split(text string) []string {
	items := []string{}
	for item := range strings.FieldsFuncSeq(text, func(r rune) bool { return r == ',' || r == '\n' }) {
		if item = strings.TrimSpace(item); item != "" {
			items = append(items, item)
		}
	}
	return items
}

// ParseTyped is the value that a person or a page gave a setting of type t, as it travels. An
// empty one is the empty list, and no value of any other type.
func ParseTyped(t v1.SettingType, text string) (string, error) {
	if t != v1.SettingType_SETTING_TYPE_LIST {
		if text == "" {
			return "", errors.New("an empty value; `code-foundry settings reset` returns a setting to its default")
		}
		return text, nil
	}
	if _, err := DecodeList(text); err == nil {
		return "", errors.New("write a list with commas between its items, such as a,b, and not as JSON")
	}
	return EncodeList(Split(text)), nil
}

// Typed is a value as ParseTyped reads it.
func Typed(t v1.SettingType, text string) string {
	if t == v1.SettingType_SETTING_TYPE_LIST {
		if items, err := DecodeList(text); err == nil {
			return strings.Join(items, ", ")
		}
	}
	return text
}

// Public is a value as the public contract has it: the JSON number of an int, the boolean of a
// bool, the array of a list and the string of anything else. A text that is no value of its
// type, which the store lets no setting have, stays a string.
func Public(t v1.SettingType, text string) pageapi.SettingData {
	switch t {
	case v1.SettingType_SETTING_TYPE_INT:
		var n int64
		if json.Unmarshal([]byte(text), &n) == nil {
			return pageapi.SettingData(text)
		}
	case v1.SettingType_SETTING_TYPE_BOOL:
		if text == "true" || text == "false" {
			return pageapi.SettingData(text)
		}
	case v1.SettingType_SETTING_TYPE_LIST:
		if items, err := DecodeList(text); err == nil {
			return pageapi.SettingData(EncodeList(items))
		}
	}
	return pageapi.SettingData(encode(text))
}

// encode is v as JSON, with < and & as they are.
func encode(v any) string {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(v) // a string or a list of them always encodes
	return strings.TrimSuffix(b.String(), "\n")
}
