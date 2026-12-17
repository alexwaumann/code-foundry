package pageop

import (
	"cmp"
	"context"
	"maps"
	"slices"
	"strings"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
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
	snap, hidden, err := s.settings(ctx)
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
			out.Values = append(out.Values, pageapi.SettingValue{Key: k, Hidden: true, Set: v != ""})
		default:
			out.Values = append(out.Values, pageapi.SettingValue{Key: k, Value: v})
		}
	}
	return out, nil
}

func (s settingsGet) Changes(pageapi.SettingsArgs) []plugin.Change {
	return []plugin.Change{plugin.On[settings.Changed](s.Bus, nil)}
}

// settings is the settings, and the keys of those that hold a secret.
func (d Deps) settings(ctx context.Context) (*v1.SettingsSnapshot, map[string]bool, error) {
	schema, err := answer(d.Settings.GetSchema(ctx, connect.NewRequest(&v1.GetSettingsSchemaRequest{})))
	if err != nil {
		return nil, nil, err
	}
	hidden := map[string]bool{}
	for _, f := range schema.GetFields() {
		hidden[f.GetKey()] = f.GetSecret()
	}
	res, err := answer(d.Settings.Get(ctx, connect.NewRequest(&v1.GetSettingsRequest{})))
	if err != nil {
		return nil, nil, err
	}
	return res.GetSettings(), hidden, nil
}

// settingsFile is all about the settings but their values.
type settingsFile struct{ Deps }

func (settingsFile) Normalize(*pageapi.None) error { return nil }

func (s settingsFile) Read(ctx context.Context, _ pageapi.None) (out pageapi.SettingsFileState, err error) {
	snap, hidden, err := s.settings(ctx)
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
	missing := slices.Clone(a.Keys)
	for _, f := range res.GetFields() {
		if len(a.Keys) > 0 && !slices.Contains(a.Keys, f.GetKey()) {
			continue
		}
		missing = slices.DeleteFunc(missing, func(k string) bool { return k == f.GetKey() })
		out.Fields = append(out.Fields, settingField(f))
	}
	if len(missing) > 0 {
		return pageapi.SettingSchema{}, notFound("setting", missing[0])
	}
	return out, nil
}

func settingField(f *v1.SettingField) pageapi.SettingField {
	out := pageapi.SettingField{
		Key: f.GetKey(), Title: f.GetTitle(), Description: f.GetDescription(), Group: f.GetGroup(), Type: named[pageapi.SettingType](f.GetType()),
		DefaultValue: f.GetDefaultValue(), Min: int32(f.GetMin()), Max: int32(f.GetMax()), Unit: f.GetUnit(), Placeholder: f.GetPlaceholder(),
		RestartRequired: f.GetRestartRequired(), UserOnly: f.GetUserOnly(), Hidden: f.GetSecret(), Page: f.GetPage(), Section: f.GetSection(), Row: f.GetRow(),
		DependsOn: f.GetDependsOn(), DependsOnValue: f.GetDependsOnValue(),
		Options: []pageapi.SettingOption{}, Replaced: []pageapi.SettingOption{},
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
			Value: v, Label: at(f.GetEnumLabels(), i), Description: at(f.GetEnumDescriptions(), i), Example: at(f.GetEnumExamples(), i),
		})
	}
	for was, now := range f.GetEnumReplaced() {
		out.Replaced = append(out.Replaced, pageapi.SettingOption{Value: was, Replacement: now})
	}
	slices.SortFunc(out.Replaced, func(a, b pageapi.SettingOption) int { return cmp.Compare(a.Value, b.Value) })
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
