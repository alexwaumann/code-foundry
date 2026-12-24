package command

import (
	"context"
	"errors"
	"fmt"
	"os/exec"
	"reflect"
	"slices"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/settingvalue"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// SettingsBackend is what the settings.* commands need of internal/api's Settings.
type SettingsBackend interface {
	GetSchema(context.Context, *connect.Request[v1.GetSettingsSchemaRequest]) (*connect.Response[v1.GetSettingsSchemaResponse], error)
	Get(context.Context) (*v1.SettingsSnapshot, error)
	Update(context.Context, *connect.Request[v1.UpdateSettingsRequest]) (*connect.Response[v1.UpdateSettingsResponse], error)
}

// RevealFunc shows a file in Finder.
type RevealFunc func(ctx context.Context, path string) error

// RevealInFinder runs `open -R path`.
func RevealInFinder(ctx context.Context, path string) error {
	if out, err := exec.CommandContext(ctx, "open", "-R", path).CombinedOutput(); err != nil {
		return fmt.Errorf("open -R %s: %w: %s", path, err, strings.TrimSpace(string(out)))
	}
	return nil
}

// settingResult is setting key: msg, and the setting as settings.get has it now.
func settingResult(ctx context.Context, r *Registry, msg, key string, warnings []string) (Result, error) {
	res := Result{Message: msg, Warnings: warnings}
	vals, err := readOperation[pageapi.SettingValues](ctx, r, "settings.get", pageapi.SettingsArgs{Keys: []string{key}})
	if err == nil && len(vals.Items) != 1 {
		err = fmt.Errorf("%d values of %s", len(vals.Items), key)
	}
	if err != nil {
		return readFailed(res, "settings.get", err), nil
	}
	res.JSON = vals.Items[0]
	return res, nil
}

// settingJSON is the --json of settings.set and settings.reset: the setting as settings.get has it.
var settingJSON = reflect.TypeFor[pageapi.SettingValue]()

// settingChange is whether uctx's caller may change f, which the settings page shows on
// pages: a user-only setting refuses everyone but the user (userOnlyRefusal).
func settingChange(uctx Context, f *v1.SettingField, pages []*v1.SettingPage) error {
	if f.GetUserOnly() && !uctx.FromUser() {
		return Failed(userOnlyRefusal(f, pages))
	}
	return nil
}

// userOnlyRefusal is why a user-only setting was not changed, and where it can be. One text
// for every reader: a model in a thread passes the place on to the user, and the user, in
// a thread's terminal or behind a page, learns why that does not count and where to go. So
// no pronoun: "you" would tell a model it may, "the user" talks past the person reading.
func userOnlyRefusal(f *v1.SettingField, pages []*v1.SettingPage) error {
	place := "Settings"
	if i := slices.IndexFunc(pages, func(p *v1.SettingPage) bool { return p.GetId() == f.GetPage() }); i >= 0 {
		place += " → " + pages[i].GetTitle()
	}
	if t := f.GetTitle(); t != "" {
		place += " → " + t
	}
	return fmt.Errorf("%s can only be changed by hand, in %s; a command from a thread (its terminal too), a page or a plugin cannot change it", f.GetKey(), place)
}

// settingsWarnings are the settings.* commands' warnings about the settings file: it
// does not parse (so it is not what is in effect), or it holds values the app ignores.
// With key set, only that key's issue is reported; else one line lists them all.
func settingsWarnings(snap *v1.SettingsSnapshot, key string) []string {
	var out []string
	if e := snap.GetLoadError(); e != "" {
		out = append(out, fmt.Sprintf("%s does not parse (%s); the last settings that loaded are in effect (the defaults if none have); fix the file by hand", snap.GetPath(), e))
	}
	var keys []string
	for _, is := range snap.GetIssues() {
		switch {
		case key == "":
			keys = append(keys, is.GetKey())
		case is.GetKey() == key:
			out = append(out, fmt.Sprintf("%s in %s is ignored: %s", key, snap.GetPath(), is.GetMessage()))
		}
	}
	if keys = slices.Compact(keys); len(keys) > 0 {
		noun := "values are"
		if len(keys) == 1 {
			noun = "value is"
		}
		out = append(out, fmt.Sprintf("%d %s ignored in %s (kept in the file until fixed; see the \"# Ignored:\" lines): %s", len(keys), noun, snap.GetPath(), strings.Join(keys, ", ")))
	}
	return out
}

// keybindingSettings starts the key of a keybinding's setting; the call follows (FormatCall).
const keybindingSettings = "keybindings."

// Views the GUI knows how to show (UiIntent.ShowView.name): the settings page and the
// help overlay (view.settings and help.open, RegisterView).
const (
	// ViewHelp is the help overlay. Params: "page" is "guide" (also without one) or "shortcuts".
	ViewHelp     = "help"
	ViewSettings = "settings"
)

// RegisterSettings registers settings.get, settings.set, settings.reset, settings.file
// and settings.reveal. reveal may be nil (RevealInFinder).
func RegisterSettings(r *Registry, b SettingsBackend, reveal RevealFunc) error {
	if reveal == nil {
		reveal = RevealInFinder
	}
	keyArg := ArgSpec{Name: "key", Type: String, Required: true, Positional: true, Description: `Setting key, e.g. "appearance.font_size", or "keybindings.tab.close" and "keybindings.pane.focus left" for the chord of a command`}
	// field looks a key up in the schema so typos are reported as such.
	// field is key's field ("" for none) and the schema it is in. A keybinding's key may spell
	// its call in another way than the field does.
	field := func(ctx context.Context, key string) (*v1.SettingField, *v1.GetSettingsSchemaResponse, error) {
		res, err := b.GetSchema(ctx, connect.NewRequest(&v1.GetSettingsSchemaRequest{}))
		if err != nil {
			return nil, nil, err
		}
		fields := res.Msg.GetFields()
		i := slices.IndexFunc(fields, func(f *v1.SettingField) bool { return f.GetKey() == key })
		if call, ok := strings.CutPrefix(key, keybindingSettings); ok && i < 0 {
			if why := WhyGone(call); why != "" {
				return nil, res.Msg, InvalidArg("key", "%s", why)
			}
			same := keybindingSettings + r.sameCall(call)
			i = slices.IndexFunc(fields, func(f *v1.SettingField) bool { return f.GetKey() == same })
		}
		if key != "" && i < 0 {
			return nil, res.Msg, InvalidArg("key", "unknown setting %q (run `code-foundry settings get` to list them)", key)
		}
		if i < 0 {
			return nil, res.Msg, nil
		}
		return fields[i], res.Msg, nil
	}
	restartNote := func(f *v1.SettingField) string {
		if f.GetRestartRequired() {
			return " (applies after a daemon restart)"
		}
		return ""
	}
	return r.RegisterAll(needs(b,
		Command{
			Name:      "settings.get",
			JSON:      reflect.TypeFor[pageapi.SettingValues](),
			NoPalette: true,
			ReadOnly:  true,
			Title:     "Show Settings",
			Description: "Print every setting as key = value, the value as JSON, or with one --keys that setting's value alone, as settings set takes it. " +
				"A password, a token or a key is never printed. `code-foundry data read settings.schema` says what each setting is: its title, type, default and values.",
			Category:     "Settings",
			NoKeybinding: true,
			Args:         []ArgSpec{{Name: "keys", Type: String, Repeatable: true, Description: "A setting's key, such as appearance.theme; repeat it for more (default: all)"}},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				keys := slices.DeleteFunc(strings.Split(a.String("keys"), "\n"), func(k string) bool { return strings.TrimSpace(k) == "" })
				var f *v1.SettingField
				for i, k := range keys {
					var err error
					if f, _, err = field(ctx, k); err != nil {
						if bad, ok := errors.AsType[*ArgError](err); ok {
							bad.Arg = "keys"
						}
						return Result{}, err
					}
					keys[i] = f.GetKey()
				}
				res, err := b.Get(ctx)
				if err != nil {
					return Result{}, err
				}
				one := ""
				if len(keys) == 1 {
					one = keys[0]
				}
				warns := settingsWarnings(res, one)
				vals, err := readOperation[pageapi.SettingValues](ctx, r, "settings.get", pageapi.SettingsArgs{Keys: keys})
				if err != nil {
					return Result{}, err
				}
				if one != "" && len(vals.Items) == 1 {
					msg := ""
					if !vals.Items[0].Hidden {
						msg = settingvalue.Typed(f.GetType(), res.GetValues()[one])
					}
					return Result{Message: msg, JSON: vals, Warnings: warns}, nil
				}
				var sb strings.Builder
				for _, v := range vals.Items {
					value := string(v.Value)
					if v.Hidden {
						value = "(hidden)"
					}
					fmt.Fprintf(&sb, "%s = %s\n", v.Key, value)
				}
				return Result{Message: strings.TrimRight(sb.String(), "\n"), JSON: vals, Warnings: warns}, nil
			},
		},
		Command{
			Name:         "settings.set",
			JSON:         settingJSON,
			NoPalette:    true,
			Title:        "Change Setting",
			Description:  "Set one setting. The value is validated against the setting's type and written to the settings file. A user-only setting is refused from a page, a plugin or a thread.",
			Category:     "Settings",
			NoKeybinding: true,
			Args: []ArgSpec{keyArg, {Name: "value", Type: String, Required: true, Positional: true, AllowEmpty: true,
				Description: `New value (bool: true/false; list: its items with commas between them, "" for an empty list; keybinding: a chord such as "cmd+shift+n", or "none")`}},
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				f, schema, err := field(ctx, a.String("key"))
				if err != nil {
					return Result{}, err
				}
				key := f.GetKey()
				if err := settingChange(uctx, f, schema.GetPages()); err != nil {
					return Result{}, err
				}
				value, err := settingvalue.ParseTyped(f.GetType(), a.String("value"))
				if err != nil {
					return Result{}, InvalidArg("value", "%s: %v", key, err)
				}
				res, err := b.Update(ctx, connect.NewRequest(&v1.UpdateSettingsRequest{Values: map[string]string{key: value}}))
				if err != nil {
					return Result{}, err
				}
				v := res.Msg.GetSettings().GetValues()[key]
				return settingResult(ctx, r, fmt.Sprintf("%s = %s%s", key, settingvalue.Public(f.GetType(), v), restartNote(f)), key, settingsWarnings(res.Msg.GetSettings(), ""))
			},
		},
		Command{
			Name:         "settings.reset",
			JSON:         settingJSON,
			NoPalette:    true,
			Title:        "Reset Setting",
			Description:  "Return one setting to its default. A user-only setting is refused from a page, a plugin or a thread.",
			Category:     "Settings",
			NoKeybinding: true,
			Args:         []ArgSpec{keyArg},
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				f, schema, err := field(ctx, a.String("key"))
				if err != nil {
					return Result{}, err
				}
				key := f.GetKey()
				if err := settingChange(uctx, f, schema.GetPages()); err != nil {
					return Result{}, err
				}
				res, err := b.Update(ctx, connect.NewRequest(&v1.UpdateSettingsRequest{Values: map[string]string{key: ""}}))
				if err != nil {
					return Result{}, err
				}
				v := res.Msg.GetSettings().GetValues()[key]
				return settingResult(ctx, r, fmt.Sprintf("%s = %s (default)%s", key, settingvalue.Public(f.GetType(), v), restartNote(f)), key, settingsWarnings(res.Msg.GetSettings(), ""))
			},
		},
		Command{
			Name:         "settings.file",
			JSON:         reflect.TypeFor[pageapi.SettingsFileState](),
			NoPalette:    true,
			ReadOnly:     true,
			Title:        "Settings File Path",
			Description:  "Print the settings file's path. --json also has what in it could not be used, and which settings wait for a restart.",
			Category:     "Settings",
			NoKeybinding: true,
			Run: func(ctx context.Context, _ Context, _ Args) (Result, error) {
				file, err := readOperation[pageapi.SettingsFileState](ctx, r, "settings.file", nil)
				if err != nil {
					return Result{}, err
				}
				return Result{Message: file.Path, JSON: file}, nil
			},
		},
		Command{
			Name:        "settings.reveal",
			JSON:        reflect.TypeFor[OpenedFolder](),
			Title:       "Open Settings File in Finder",
			Description: "Show the settings file in Finder.",
			Category:    "Settings",
			Run: func(ctx context.Context, _ Context, _ Args) (Result, error) {
				res, err := b.Get(ctx)
				if err != nil {
					return Result{}, err
				}
				p := res.GetPath()
				if err := reveal(ctx, p); err != nil {
					return Result{}, err
				}
				return Result{Message: "revealed " + p, JSON: OpenedFolder{Path: p}}, nil
			},
		},
	)...)
}
