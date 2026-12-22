package plugintest

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"math"
	"reflect"
	"slices"
	"strconv"
	"time"

	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/types/dynamicpb"

	"github.com/alexwaumann/code-foundry/internal/publicvalue"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// CheckProviders is plugin.CheckProviders, and holds each provider that answers with a
// protobuf message to its operation's declared result. The others return the declared type.
func CheckProviders(providers []plugin.Provider) error {
	if err := plugin.CheckProviders(providers); err != nil {
		return err
	}
	for _, p := range providers {
		if m := p.Message(); m != nil {
			if err := CheckMessage(p.Operation(), m); err != nil {
				return err
			}
		}
	}
	return nil
}

// CheckMessage reports how m's type, as a page gets it, differs from the operation's
// declared result. A field added to a message is a decision about the page API: declare it,
// or stop sending it.
func CheckMessage(op pageapi.Operation, m proto.Message) error {
	check := func(every bool) error {
		raw, err := plugin.ProtoJSON(m)
		if err != nil {
			return err
		}
		return CheckResult(op, raw, every)
	}
	proto.Reset(m)
	// An enum that stands for none is left out, so the required ones say something.
	for i := range m.ProtoReflect().Descriptor().Fields().Len() {
		if f := m.ProtoReflect().Descriptor().Fields().Get(i); (f.Enum() != nil || texts[f.FullName()] != nil) && !f.IsList() {
			m.ProtoReflect().Set(f, scalar(f, 0))
		}
	}
	if err := check(false); err != nil {
		return err
	}
	for n := range 12 { // more than any enum has values
		Fill(m, n)
		if err := check(true); err != nil {
			return err
		}
	}
	return nil
}

// Fill gives every field of m a value, and returns m. Another n gives other ones, of enums too.
func Fill[M proto.Message](m M, n int) M {
	proto.Reset(m)
	fill(m.ProtoReflect(), n)
	return m
}

// CheckResult reports how data, a provider's value, differs from the operation's declared
// result: a field that is not declared, one that is missing, a wrong type, an unknown enum
// value or a null the types do not allow. With every, an optional field must be there too,
// which checks the declaration against a value that has everything.
func CheckResult(op pageapi.Operation, data []byte, every bool) error {
	var v any
	if err := json.Unmarshal(data, &v); err != nil {
		return err
	}
	return checkValue(op.Result(), v, op.Name, every)
}

func checkValue(t reflect.Type, v any, at string, every bool) error {
	bad := func() error { return fmt.Errorf("%s: %v (%T) is not a %s", at, v, v, t) }
	if t.Kind() == reflect.Pointer {
		if v == nil {
			return nil
		}
		return checkValue(t.Elem(), v, at, every)
	}
	if t == reflect.TypeFor[time.Time]() {
		s, _ := v.(string)
		if _, err := time.Parse(time.RFC3339, s); err != nil {
			return bad()
		}
		return nil
	}
	if t == reflect.TypeFor[json.RawMessage]() {
		return nil // any JSON
	}
	if t == reflect.TypeFor[pageapi.SettingData]() {
		switch v := v.(type) {
		case string, bool, float64:
			return nil
		case []any:
			return checkValue(reflect.TypeFor[[]string](), v, at, every)
		}
		return bad()
	}
	switch t.Kind() {
	case reflect.Bool:
		if _, ok := v.(bool); !ok {
			return bad()
		}
	case reflect.Int, reflect.Int32:
		if n, ok := v.(float64); !ok || n != math.Trunc(n) {
			return bad()
		}
	case reflect.Float64:
		if _, ok := v.(float64); !ok {
			return bad()
		}
	case reflect.String:
		s, ok := v.(string)
		if values := pageapi.Values(t); !ok || values != nil && !slices.Contains(values, s) {
			return bad()
		}
	case reflect.Slice:
		if t.Elem().Kind() == reflect.Uint8 {
			s, ok := v.(string)
			if _, err := base64.StdEncoding.DecodeString(s); !ok || err != nil {
				return bad()
			}
			return nil
		}
		list, ok := v.([]any)
		if !ok {
			return bad()
		}
		for i, e := range list {
			if err := checkValue(t.Elem(), e, at+"["+strconv.Itoa(i)+"]", every); err != nil {
				return err
			}
		}
	case reflect.Struct:
		object, ok := v.(map[string]any)
		if !ok {
			return bad()
		}
		fields := pageapi.Fields(t)
		for name := range object {
			if !slices.Contains(pageapi.Names(fields), name) {
				return fmt.Errorf("%s.%s is not declared", at, name)
			}
		}
		for _, f := range fields {
			member, ok := object[f.Name]
			if !ok {
				if every || !f.Optional {
					return fmt.Errorf("%s.%s is missing", at, f.Name)
				}
				continue
			}
			if member == nil && f.Optional {
				return fmt.Errorf("%s.%s is null and not left out", at, f.Name)
			}
			if f.Text {
				s, ok := member.(string)
				if _, err := strconv.ParseInt(s, 10, 64); !ok || err != nil {
					return fmt.Errorf("%s.%s: %v is not a number in a string", at, f.Name, member)
				}
				continue
			}
			if err := checkValue(f.Type, member, at+"."+f.Name, every); err != nil {
				return err
			}
		}
	default:
		return fmt.Errorf("%s: no check for a %s", at, t)
	}
	return nil
}

// fill gives every field of m a value, and one element to every list. An enum gets the nth
// of those that the contract has a word for, counted around, so that a few rounds see them all.
func fill(m protoreflect.Message, n int) {
	fields := m.Descriptor().Fields()
	for i := range fields.Len() {
		f := fields.Get(i)
		switch {
		case f.IsMap():
			continue
		case f.IsList() && f.Message() != nil:
			fill(m.Mutable(f).List().AppendMutable().Message(), n)
		case f.IsList():
			m.Mutable(f).List().Append(scalar(f, n))
		case f.Message() != nil:
			fill(m.Mutable(f).Message(), n)
		default:
			m.Set(f, scalar(f, n))
		}
	}
}

// texts are the text fields of the messages that hold one of a closed set: the stores have
// those as texts.
var texts = map[protoreflect.FullName]pageapi.Enum{
	"codefoundry.v1.ActivityStats.commits_source":        pageapi.CommitsSource(""),
	"codefoundry.v1.InstalledSkill.scope":                pageapi.SkillScope(""),
	"codefoundry.v1.PluginCommand.menus":                 pageapi.PluginMenu(""),
	"codefoundry.v1.PluginInstall.kind":                  pageapi.PluginSourceKind(""),
	"codefoundry.v1.PluginSurface.scope":                 pageapi.PluginScope(""),
	"codefoundry.v1.PluginWakeArg.context":               pageapi.PluginWakeContext(""),
	"codefoundry.v1.PluginWakeArg.type":                  pageapi.PluginWakeArgType(""),
	"codefoundry.v1.PullRequestDetail.viewer_permission": pageapi.RepoPermission(""),
	"codefoundry.v1.UpdateStatus.channel":                pageapi.UpdateChannel(""),
}

func scalar(f protoreflect.FieldDescriptor, n int) protoreflect.Value {
	switch f.Kind() {
	case protoreflect.BoolKind:
		return protoreflect.ValueOfBool(true)
	case protoreflect.StringKind:
		if e, closed := texts[f.FullName()]; closed {
			return protoreflect.ValueOfString(e.Values()[n%len(e.Values())])
		}
		return protoreflect.ValueOfString("text")
	case protoreflect.BytesKind:
		return protoreflect.ValueOfBytes([]byte("bytes"))
	case protoreflect.EnumKind:
		var named []protoreflect.EnumNumber
		for i := range f.Enum().Values().Len() {
			number := f.Enum().Values().Get(i).Number()
			if publicvalue.Of(dynamicpb.NewEnumType(f.Enum()).New(number)) != "" {
				named = append(named, number)
			}
		}
		return protoreflect.ValueOfEnum(named[n%len(named)])
	case protoreflect.Int32Kind, protoreflect.Sint32Kind, protoreflect.Sfixed32Kind:
		return protoreflect.ValueOfInt32(7)
	case protoreflect.Uint32Kind, protoreflect.Fixed32Kind:
		return protoreflect.ValueOfUint32(7)
	case protoreflect.Int64Kind, protoreflect.Sint64Kind, protoreflect.Sfixed64Kind:
		return protoreflect.ValueOfInt64(7)
	case protoreflect.Uint64Kind, protoreflect.Fixed64Kind:
		return protoreflect.ValueOfUint64(7)
	case protoreflect.FloatKind:
		return protoreflect.ValueOfFloat32(7)
	case protoreflect.DoubleKind:
		return protoreflect.ValueOfFloat64(7)
	}
	return f.Default()
}
