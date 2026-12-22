package pageop

import (
	"bytes"
	"cmp"
	"context"
	"maps"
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
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.SettingsFile, settingsFile{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.SettingsSchema, settingsSchema{d}) })
}

// settingsGet is the values of some settings, or of all.
type settingsGet struct{ Deps }

func (settingsGet) Normalize(a *pageapi.SettingsArgs) error { return normalizeKeys(a) }

// normalizeKeys sorts the keys, so that the same ones in another order are the same read. One
// that does not exist is no error here: a keybinding's comes with its plugin's command.
func normalizeKeys(a *pageapi.SettingsArgs) error {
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

func (s settingsGet) Read(ctx context.Context, a pageapi.SettingsArgs) (out pageapi.SettingValues, err error) {
	snap, types, hidden, err := s.settings(ctx)
	if err != nil {
		return out, err
	}
	values, keys := snap.GetValues(), a.Keys
	if len(keys) == 0 {
		keys = slices.Sorted(maps.Keys(values))
	}
	for _, k := range keys {
		v, ok := values[k]
		switch {
		case !ok:
			return pageapi.SettingValues{}, notFound("setting", k)
		case hidden[k]:
			out.Items = append(out.Items, pageapi.SettingValue{Key: k, Hidden: true, Set: v != ""})
		default:
			out.Items = append(out.Items, pageapi.SettingValue{Key: k, Value: settingvalue.Public(types[k], v)})
		}
	}
	return out, nil
}

func (s settingsGet) Changes(pageapi.SettingsArgs) []plugin.Change {
	return []plugin.Change{plugin.On[settings.Changed](s.Bus, nil)}
}

// settings is the settings, the type of each by its key, and the keys of those that hold a secret.
func (d Deps) settings(ctx context.Context) (snap *v1.SettingsSnapshot, types map[string]v1.SettingType, hidden map[string]bool, err error) {
	schema, err := answer(d.Settings.GetSchema(ctx, connect.NewRequest(&v1.GetSettingsSchemaRequest{})))
	if err != nil {
		return nil, nil, nil, err
	}
	types, hidden = map[string]v1.SettingType{}, map[string]bool{}
	for _, f := range schema.GetFields() {
		types[f.GetKey()], hidden[f.GetKey()] = f.GetType(), f.GetSecret()
	}
	res, err := answer(d.Settings.Get(ctx, connect.NewRequest(&v1.GetSettingsRequest{})))
	if err != nil {
		return nil, nil, nil, err
	}
	return res.GetSettings(), types, hidden, nil
}

// settingsFile is all about the settings but their values.
type settingsFile struct{ Deps }

func (settingsFile) Normalize(*pageapi.None) error { return nil }

func (s settingsFile) Read(ctx context.Context, _ pageapi.None) (out pageapi.SettingsFileState, err error) {
	snap, _, hidden, err := s.settings(ctx)
	if err != nil {
		return out, err
	}
	out = pageapi.SettingsFileState{
		Path: snap.GetPath(), Revision: int(snap.GetRevision()), LoadError: snap.GetLoadError(), RestartPending: snap.GetRestartPending(),
	}
	for _, i := range snap.GetIssues() {
		message := withoutLogin(i.GetMessage()) // it quotes a registry's address as it was typed
		if hidden[i.GetKey()] {
			message = "this value is not allowed" // the message can quote it
		}
		out.Issues = append(out.Issues, pageapi.SettingIssue{Key: i.GetKey(), Message: message})
	}
	return out, nil
}

func (s settingsFile) Changes(pageapi.None) []plugin.Change {
	return []plugin.Change{plugin.On[settings.Changed](s.Bus, nil)}
}

// settingsSchema is what settings there are.
type settingsSchema struct{ Deps }

func (settingsSchema) Normalize(a *pageapi.SettingsArgs) error { return normalizeKeys(a) }

func (s settingsSchema) Read(ctx context.Context, a pageapi.SettingsArgs) (out pageapi.SettingSchema, err error) {
	res, err := answer(s.Settings.GetSchema(ctx, connect.NewRequest(&v1.GetSettingsSchemaRequest{})))
	if err != nil {
		return out, err
	}
	if out.Groups, err = allSameFields[pageapi.SettingGroup](res.GetGroups()); err != nil {
		return out, err
	}
	if out.Pages, err = allSameFields[pageapi.SettingPage](res.GetPages()); err != nil {
		return out, err
	}
	types := map[string]v1.SettingType{}
	for _, f := range res.GetFields() {
		types[f.GetKey()] = f.GetType()
	}
	missing := slices.Clone(a.Keys)
	for _, f := range res.GetFields() {
		if len(a.Keys) > 0 && !slices.Contains(a.Keys, f.GetKey()) {
			continue
		}
		missing = slices.DeleteFunc(missing, func(k string) bool { return k == f.GetKey() })
		out.Fields = append(out.Fields, settingField(f, types[f.GetDependsOn()]))
	}
	if len(missing) > 0 {
		return pageapi.SettingSchema{}, notFound("setting", missing[0])
	}
	return out, nil
}

// settingField is f, which is used with a setting of type switchType or with none.
func settingField(f *v1.SettingField, switchType v1.SettingType) pageapi.SettingField {
	data := func(text string) pageapi.SettingData { return settingvalue.Public(f.GetType(), text) }
	out := pageapi.SettingField{
		Key: f.GetKey(), Title: f.GetTitle(), Description: f.GetDescription(), Group: f.GetGroup(), Type: named[pageapi.SettingType](f.GetType()),
		DefaultValue: data(f.GetDefaultValue()), Unit: f.GetUnit(), Placeholder: f.GetPlaceholder(),
		RestartRequired: f.GetRestartRequired(), UserOnly: f.GetUserOnly(), Hidden: f.GetSecret(), Page: f.GetPage(), Section: f.GetSection(), Row: f.GetRow(),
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

// schemaPace is how often the schema, which is long, is read again while plugins start.
const schemaPace = time.Second

// A keybinding's setting comes with its command, and can be named anew by the plugin. A theme
// is a value of two settings.
func (s settingsSchema) Changes(pageapi.SettingsArgs) []plugin.Change {
	return []plugin.Change{plugin.Paced(schemaPace,
		plugin.On[settings.Changed](s.Bus, nil), plugin.On(s.Bus, installedChanged("")), plugin.On[usertheme.Changed](s.Bus, nil),
	)}
}
