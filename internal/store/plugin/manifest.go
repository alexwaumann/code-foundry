package plugin

import (
	"cmp"
	"reflect"
	"slices"

	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// What the app reads from a plugin's manifest besides its fields. It is here, and not in
// pluginsdk, because no plugin asks its own manifest.

// displayName is what the app calls the plugin: its display name, else its name.
func displayName(m pluginsdk.Manifest) string { return cmp.Or(m.DisplayName, m.Name) }

// frontendOnly reports whether the manifest declares packaged pages in place of an executable.
// Use it on a validated manifest.
func frontendOnly(m pluginsdk.Manifest) bool {
	return len(m.Exec) == 0 && len(m.Surfaces) > 0 && m.Surfaces[0].Entry != ""
}

// hasFrontend reports whether any surface uses the package's public ui/ tree.
func hasFrontend(m pluginsdk.Manifest) bool {
	return slices.ContainsFunc(m.Surfaces, func(s pluginsdk.SurfaceSpec) bool { return s.Entry != "" })
}

// defaultTimeout is how many seconds a command may take when its manifest does not say.
const defaultTimeout = 30

// timeoutSeconds is how long one run of the command may take.
func timeoutSeconds(c pluginsdk.CommandSpec) int {
	if c.TimeoutSeconds <= 0 {
		return defaultTimeout
	}
	return c.TimeoutSeconds
}

// menuArg is the arg that takes the item of menu: the command's first arg with the menu's
// context, which has the menu's name. False when it has none (LoadManifest refuses such a
// manifest).
func menuArg(c pluginsdk.CommandSpec, menu pageapi.PluginMenu) (pluginsdk.ArgSpec, bool) {
	return find(c.Args, func(a pluginsdk.ArgSpec) bool { return a.Context == pluginsdk.ArgContext(menu) })
}

// wakeSource is the manifest's wake source called name.
func wakeSource(m pluginsdk.Manifest, name string) (pluginsdk.WakeSpec, bool) {
	return find(m.Wakes, func(w pluginsdk.WakeSpec) bool { return w.Name == name })
}

// wakeArg is the source's arg called name.
func wakeArg(w pluginsdk.WakeSpec, name string) (pluginsdk.WakeArgSpec, bool) {
	return find(w.Args, func(a pluginsdk.WakeArgSpec) bool { return a.Name == name })
}

func find[T any](list []T, is func(T) bool) (T, bool) {
	if i := slices.IndexFunc(list, is); i >= 0 {
		return list[i], true
	}
	var none T
	return none, false
}

// Supported is the manifest without the commands, surfaces and wakes that have a word this
// protocol does not have, such as a scope of a newer one: what the app can show of a plugin
// that was made for another protocol. Nothing else of it is checked.
func Supported(m pluginsdk.Manifest) pluginsdk.Manifest {
	without := func(v any) bool { return !allKnown(reflect.ValueOf(v)) }
	m.Commands = slices.DeleteFunc(slices.Clone(m.Commands), func(c pluginsdk.CommandSpec) bool { return without(c) })
	m.Surfaces = slices.DeleteFunc(slices.Clone(m.Surfaces), func(s pluginsdk.SurfaceSpec) bool { return without(s) })
	m.Wakes = slices.DeleteFunc(slices.Clone(m.Wakes), func(w pluginsdk.WakeSpec) bool { return without(w) })
	return m
}

// allKnown says whether every word of a closed set in v, a field of it or an item of a list in
// it, is one of that set's values or left out.
func allKnown(v reflect.Value) bool {
	switch v.Kind() {
	case reflect.Pointer:
		return v.IsNil() || allKnown(v.Elem())
	case reflect.Slice:
		for i := range v.Len() {
			if !allKnown(v.Index(i)) {
				return false
			}
		}
	case reflect.Struct:
		for i := range v.NumField() {
			if !allKnown(v.Field(i)) {
				return false
			}
		}
	case reflect.String:
		if words := pageapi.Values(v.Type()); words != nil && v.String() != "" {
			return slices.Contains(words, v.String())
		}
	}
	return true
}
