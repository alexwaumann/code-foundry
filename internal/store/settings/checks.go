package settings

import (
	"fmt"
	"reflect"

	"github.com/alexwaumann/code-foundry/internal/fsx"
)

// namedChecks are the field checks by the name cmd/mockgen writes for each field that has
// one (FieldChecks); the mock daemon runs its port of the check of that name.
var namedChecks = map[string]func(string) error{
	"modelList":        checkModelList,
	"branchPrefix":     checkBranchPrefix,
	"executable":       checkExecutable,
	"backdropFile":     checkBackdropFile,
	"registries":       checkRegistries,
	"pausedBackground": checkPausedBackground,
	"pluginView":       checkPluginView,
	"snoozeEvents":     checkSnoozeEvents,
	"includeIgnored":   fsx.CheckIncludeSetting,
}

// FieldChecks names the extra check (Field.check) of every static field that has one, by
// key, for cmd/mockgen. A check without a name here is an error: the mock must port it.
func FieldChecks() (map[string]string, error) {
	byPtr := map[uintptr]string{}
	for name, fn := range namedChecks {
		byPtr[reflect.ValueOf(fn).Pointer()] = name
	}
	out := map[string]string{}
	for _, f := range staticFields {
		if f.check == nil {
			continue
		}
		name, ok := byPtr[reflect.ValueOf(f.check).Pointer()]
		if !ok {
			return nil, fmt.Errorf("settings: %s has a check with no name in namedChecks", f.Key)
		}
		out[f.Key] = name
	}
	return out, nil
}
