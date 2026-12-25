package pageop

import (
	"bytes"
	"cmp"
	"context"
	"slices"
	"strings"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/settingvalue"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/settings"
	"github.com/alexwaumann/code-foundry/internal/store/usertheme"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.SettingsGet, settingsGet{d}) })
}

// settingsGet is the settings, some or all, with what each is, and the file they are in.
type settingsGet struct{ Deps }

// Normalize sorts the keys, so that the same ones in another order are the same read. One that
// does not exist is no error here: a keybinding's comes with its plugin's command.
func (settingsGet) Normalize(a *pageapi.SettingsArgs) error {
	for i, k := range a.Keys {
		if a.Keys[i] = strings.TrimSpace(k); a.Keys[i] == "" {
			return pageapi.Errorf(pageapi.Invalid, "expected the key of a setting")
		}
	}
	slices.Sort(a.Keys)
	a.Keys = slices.Compact(a.Keys)
	if len(a.Keys) == 0 {
		a.Keys = nil
	}
	return nil
}

func (s settingsGet) Read(ctx context.Context, a pageapi.SettingsArgs) (out pageapi.Settings, err error) {
	schema, err := answer(s.Settings.GetSchema(ctx, connect.NewRequest(&v1.GetSettingsSchemaRequest{})))
	if err != nil {
		return out, err
	}
	snap, err := plain(s.Settings.Get(ctx))
	if err != nil {
		return out, err
	}
	types := map[string]v1.SettingType{}
	for _, f := range schema.GetFields() {
		types[f.GetKey()] = f.GetType()
	}
	values := snap.GetValues()
	mine := func(key string) bool { return len(a.Keys) == 0 || slices.Contains(a.Keys, key) }
	var found []string
	for _, f := range schema.GetFields() {
		k := f.GetKey()
		v, ok := values[k]
		if !mine(k) || !ok {
			continue
		}
		found = append(found, k)
		item := pageapi.Setting{SettingField: settingField(f, types[f.GetDependsOn()])}
		if f.GetSecret() {
			item.Set = v != ""
		} else {
			item.Value = settingvalue.Public(f.GetType(), v)
		}
		out.Items = append(out.Items, item)
	}
	for _, k := range a.Keys {
		if !slices.Contains(found, k) {
			return pageapi.Settings{}, notFound("setting", k)
		}
	}
	out.Path, out.LoadError = snap.GetPath(), snap.GetLoadError()
	out.Issues, out.RestartPending = []pageapi.SettingIssue{}, []string{}
	out.Groups, out.Pages = []pageapi.SettingGroup{}, []pageapi.SettingPage{}
	for _, i := range snap.GetIssues() {
		if !mine(i.GetKey()) {
			continue
		}
		message := withoutLogin(i.GetMessage()) // it quotes a registry's address as it was typed
		if slices.ContainsFunc(schema.GetFields(), func(f *v1.SettingField) bool { return f.GetKey() == i.GetKey() && f.GetSecret() }) {
			message = "this value is not allowed" // the message can quote it
		}
		out.Issues = append(out.Issues, pageapi.SettingIssue{Key: i.GetKey(), Message: message})
	}
	for _, k := range snap.GetRestartPending() {
		if mine(k) {
			out.RestartPending = append(out.RestartPending, k)
		}
	}
	if len(a.Keys) == 0 {
		if out.Groups, err = allSameFields[pageapi.SettingGroup](schema.GetGroups()); err != nil {
			return out, err
		}
		if out.Pages, err = allSameFields[pageapi.SettingPage](schema.GetPages()); err != nil {
			return out, err
		}
	}
	return out, nil
}

// schemaPace is how often the settings are read again while plugins start: what each setting
// is, which is long, changes then.
const schemaPace = time.Second

// A setting's value changes with the file. A keybinding's setting comes with its command, and
// can be named anew by the plugin; a theme is a value of two settings.
func (s settingsGet) Changes(pageapi.SettingsArgs) []plugin.Change {
	return []plugin.Change{
		plugin.On[settings.Changed](s.Bus, nil),
		plugin.Paced(schemaPace, plugin.On(s.Bus, installedChanged("")), plugin.On[usertheme.Changed](s.Bus, nil)),
	}
}

// settingField is f, which is used with a setting of type switchType or with none.
func settingField(f *v1.SettingField, switchType v1.SettingType) pageapi.SettingField {
	data := func(text string) pageapi.SettingData { return settingvalue.Public(f.GetType(), text) }
	out := pageapi.SettingField{
		Key: f.GetKey(), Title: f.GetTitle(), Description: f.GetDescription(), Group: f.GetGroup(), Type: named[pageapi.SettingType](f.GetType()),
		DefaultValue: data(f.GetDefaultValue()), Unit: f.GetUnit(), Placeholder: f.GetPlaceholder(),
		RestartRequired: f.GetRestartRequired(), UserOnly: f.GetUserOnly(), Asks: f.GetAsks(), Hidden: f.GetSecret(), Page: f.GetPage(), Section: f.GetSection(), Row: f.GetRow(),
		DependsOn: f.GetDependsOn(),
		Options:   []pageapi.SettingOption{}, Replaced: []pageapi.SettingOption{},
	}
	if f.GetType() == v1.SettingType_SETTING_TYPE_INT {
		least, most := int32(f.GetMin()), int32(f.GetMax())
		out.Min, out.Max = &least, &most
	}
	if f.GetDependsOn() != "" {
		out.DependsOnValue = settingvalue.Public(switchType, cmp.Or(f.GetDependsOnValue(), "true"))
	}
	// The lists are parallel to the values, or empty.
	at := func(list []string, i int) string {
		if i < len(list) {
			return list[i]
		}
		return ""
	}
	for i, v := range f.GetEnumValues() {
		out.Options = append(out.Options, pageapi.SettingOption{
			Value: data(v), Label: at(f.GetEnumLabels(), i), Description: at(f.GetEnumDescriptions(), i), Example: at(f.GetEnumExamples(), i),
		})
	}
	for was, now := range f.GetEnumReplaced() {
		out.Replaced = append(out.Replaced, pageapi.SettingOption{Value: data(was), Replacement: data(now)})
	}
	slices.SortFunc(out.Replaced, func(a, b pageapi.SettingOption) int { return bytes.Compare(a.Value, b.Value) })
	return out
}
