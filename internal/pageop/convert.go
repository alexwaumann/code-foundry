package pageop

import (
	"encoding/json"
	"fmt"
	"net/url"
	"reflect"
	"regexp"
	"slices"

	"google.golang.org/protobuf/proto"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// sameFields is a message as the declared T: the fields that both have under one name. It is
// for a record that leaves a field of the message out, or has it inside another type. What T
// has and the message has not stays empty, and TestSameFields tells whether that is meant.
func sameFields[T any](m proto.Message) (out T, err error) {
	raw, err := plugin.ProtoJSON(m)
	if err == nil {
		err = json.Unmarshal(raw, &out)
	}
	if err != nil {
		return out, pageapi.Errorf(pageapi.Failed, "cannot read a %s: %v", m.ProtoReflect().Descriptor().Name(), err)
	}
	onlyKnown(reflect.ValueOf(&out).Elem())
	return out, nil
}

// onlyKnown empties the fields of v that hold a word their type does not have: GitHub's and
// Claude Code's sets grow, and the rest of what they say is still right.
func onlyKnown(v reflect.Value) {
	switch v.Kind() {
	case reflect.Pointer:
		if !v.IsNil() {
			onlyKnown(v.Elem())
		}
	case reflect.Slice:
		for i := range v.Len() {
			onlyKnown(v.Index(i))
		}
	case reflect.Struct:
		for i := range v.NumField() {
			if v.Field(i).CanSet() {
				onlyKnown(v.Field(i))
			}
		}
	case reflect.String:
		if words := pageapi.Values(v.Type()); words != nil && !slices.Contains(words, v.String()) {
			v.SetString("")
		}
	}
}

// allSameFields is sameFields for each of a list.
func allSameFields[T any, M proto.Message](list []M) ([]T, error) {
	out := make([]T, len(list))
	for i, m := range list {
		v, err := sameFields[T](m)
		if err != nil {
			return nil, err
		}
		out[i] = v
	}
	return out, nil
}

var addressIn = regexp.MustCompile(`[a-zA-Z][a-zA-Z0-9+.-]*://[^\s"'<>]+`)

// cleanAddresses is text whose addresses have no user, query or fragment, any of which can be a
// password or a token. Each address that had one ends with mark. One that cannot be read is
// left out whole.
func cleanAddresses(text, mark string) string {
	return addressIn.ReplaceAllStringFunc(text, func(address string) string {
		u, err := url.Parse(address)
		if err != nil {
			return "…"
		}
		if u.User == nil && u.RawQuery == "" && u.Fragment == "" {
			return address
		}
		u.User, u.RawQuery, u.Fragment = nil, "", ""
		return u.String() + mark
	})
}

// withoutLogin is cleanAddresses for a text that is an address, or that quotes one as somebody
// typed it. An address that git was given can have a token in it.
func withoutLogin(text string) string { return cleanAddresses(text, "") }

// notFound is the error for a name that nothing has.
func notFound(what, name string) error {
	return pageapi.Errorf(pageapi.NotFound, "%s", fmt.Sprintf("no %s %q", what, name))
}
