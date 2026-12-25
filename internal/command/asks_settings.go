package command

import (
	"context"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/settingvalue"
	"github.com/alexwaumann/code-foundry/internal/store/request"
)

// Four settings name a program that runs outside the sandbox, or where plugins come from: the
// claude and gh executables, the editor command and the plugin registries (their field's asks).
// Each is a line of the settings file, and what it names runs from then on. So a sandboxed
// thread's change of one, or a page's, asks the user first; a thread out of a sandbox could
// write the file itself. The call is held whole, since it sets all of its settings or none.
// Every other setting is free.

// asksSettingsHelp is what settings.set and settings.reset say of these settings.
const asksSettingsHelp = "A change of advanced.claude_path, advanced.gh_path, gitops.editor_command or plugins.registries " +
	"waits for the user's yes when a sandboxed thread or a page makes it (the call is held whole)."

// settingLookup is key's field and the schema it is in (RegisterSettings).
type settingLookup func(ctx context.Context, key string) (*v1.SettingField, *v1.GetSettingsSchemaResponse, error)

// settingChanged is one setting of a call, with its value as the file holds it.
type settingChanged struct {
	f     *v1.SettingField
	value string
}

// setSettingsAsk is settings.set's question: nil when none of the call's settings asks, or
// none of those changes. What would refuse the call refuses it here, before anything is asked.
func setSettingsAsk(b SettingsBackend, field settingLookup) func(context.Context, Context, Args) (*request.Ask, error) {
	return func(ctx context.Context, uctx Context, a Args) (*request.Ask, error) {
		pairs, err := splitSettingPairs(a)
		if err != nil {
			return nil, err
		}
		snap, err := b.Get(ctx)
		if err != nil {
			return nil, err
		}
		var all, asking []settingChanged
		for _, p := range pairs {
			f, schema, err := field(ctx, p.key)
			if err != nil {
				return nil, err
			}
			if err := settingChange(uctx, f, schema.GetPages()); err != nil {
				return nil, err
			}
			v, err := settingvalue.ParseTyped(f.GetType(), p.value)
			if err != nil {
				return nil, InvalidArg("value", "%s: %v", f.GetKey(), err)
			}
			if err := shown("value", v); err != nil {
				return nil, err
			}
			all = append(all, settingChanged{f, v})
			if f.GetAsks() != "" && snap.GetValues()[f.GetKey()] != v {
				asking = append(asking, settingChanged{f, v})
			}
		}
		if len(asking) == 0 {
			return nil, nil
		}
		keys := make([]string, len(all))
		lines := make([]string, len(all))
		for i, c := range all {
			keys[i] = c.f.GetKey()
			lines[i] = c.f.GetKey() + " = " + settingvalue.Typed(c.f.GetType(), c.value)
		}
		ask := &request.Ask{
			Title: "Change these settings?", Summary: "Set " + keys[0], Command: strings.Join(lines, "\n"),
			Allow: "Change settings", Deny: denyLabel,
			Call: &request.Call{Command: "settings.set", Args: map[string]string{"key": strings.Join(keys, "\n"), "value": a.String("value")}},
		}
		if len(all) == 1 {
			c := all[0]
			ask.Title, ask.Command, ask.Allow = "Change the "+lowerFirst(c.f.GetTitle())+"?", settingvalue.Typed(c.f.GetType(), c.value), "Change setting"
		} else {
			ask.Summary += " and " + strconv.Itoa(len(all)-1) + " more"
		}
		ask.Note = settingsNote(asking, len(all) > 1)
		return ask, nil
	}
}

// resetSettingAsk is settings.reset's question: nil for a setting that asks nothing, or that has
// its default already.
func resetSettingAsk(b SettingsBackend, field settingLookup) func(context.Context, Context, Args) (*request.Ask, error) {
	return func(ctx context.Context, uctx Context, a Args) (*request.Ask, error) {
		f, schema, err := field(ctx, a.String("key"))
		if err != nil {
			return nil, err
		}
		if err := settingChange(uctx, f, schema.GetPages()); err != nil {
			return nil, err
		}
		snap, err := b.Get(ctx)
		if err != nil {
			return nil, err
		}
		if f.GetAsks() == "" || snap.GetValues()[f.GetKey()] == f.GetDefaultValue() {
			return nil, nil
		}
		note := "It goes back to its default"
		def := settingvalue.Typed(f.GetType(), f.GetDefaultValue())
		if def == "" && f.GetType() != v1.SettingType_SETTING_TYPE_LIST {
			def = f.GetPlaceholder()
		}
		if def != "" {
			note += ", " + def
		}
		return &request.Ask{
			Title: "Reset the " + lowerFirst(f.GetTitle()) + "?", Summary: "Reset " + f.GetKey(),
			Note:  note + ". " + settingsNote([]settingChanged{{f: f}}, false),
			Allow: "Reset setting", Deny: denyLabel,
			Call: &request.Call{Command: "settings.reset", Args: map[string]string{"key": f.GetKey()}},
		}, nil
	}
}

// settingsNote is what follows from changing what asks: each one's asks, named when there are
// several, and when it applies.
func settingsNote(asking []settingChanged, named bool) string {
	var out, later []string
	for _, c := range asking {
		s := c.f.GetAsks()
		if named {
			s = c.f.GetTitle() + ": " + s
		}
		out = append(out, s)
		if c.f.GetRestartRequired() {
			later = append(later, c.f.GetKey())
		}
	}
	switch {
	case len(later) == 0:
	case !named:
		out = append(out, "It applies after a daemon restart.")
	case len(later) == 1:
		out = append(out, later[0]+" applies after a daemon restart.")
	default:
		out = append(out, strings.Join(later, " and ")+" apply after a daemon restart.")
	}
	return strings.Join(out, " ")
}

// lowerFirst is s with its first letter in lower case, for a title in a sentence.
func lowerFirst(s string) string {
	r, n := utf8.DecodeRuneInString(s)
	return string(unicode.ToLower(r)) + s[n:]
}
