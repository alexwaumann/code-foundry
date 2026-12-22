package settings

import (
	"fmt"
	"reflect"

	"github.com/alexwaumann/code-foundry/internal/fsx"
)

// namedChecks are the field checks by the name cmd/mockgen writes for each field that has
// one (FieldChecks); the mock daemon runs its port of the check of that name.
var namedChecks = map[string]any{
	"modelList":        checkModelList,
	"fonts":            checkFonts,
	"branchPrefix":     checkBranchPrefix,
	"executable":       checkExecutable,
	"backdropFile":     checkBackdropFile,
	"registries":       checkRegistries,
	"pausedBackground": checkPausedBackground,
	"pluginView":       checkPluginView,
	"snoozeEvents":     checkSnoozeEvents,
	"includeIgnored":   fsx.CheckIncludeSetting,
}

// FieldChecks names the extra check (Field.check or checkList) of every static field that has one, by
// key, for cmd/mockgen. A check without a name here is an error: the mock must port it.
func FieldChecks() (map[string]string, error) {
	byPtr := map[uintptr]string{}
	for name, fn := range namedChecks {
		byPtr[reflect.ValueOf(fn).Pointer()] = name
	}
	out := map[string]string{}
	for _, f := range staticFields {
		check := reflect.ValueOf(f.check)
		if f.checkList != nil {
			check = reflect.ValueOf(f.checkList)
		}
		if check.IsNil() {
			continue
		}
		name, ok := byPtr[check.Pointer()]
		if !ok {
			return nil, fmt.Errorf("settings: %s has a check with no name in namedChecks", f.Key)
		}
		out[f.Key] = name
	}
	return out, nil
}

// FileList is how the file has a List field, for cmd/mockgen (listText).
type FileList struct {
	Spaces bool `json:"spaces,omitempty"`
	None   bool `json:"none,omitempty"`
}

// FileLists are the List fields' forms in the file, by key.
func FileLists() map[string]FileList {
	out := map[string]FileList{}
	for _, f := range staticFields {
		if f.Type == List {
			out[f.Key] = FileList{Spaces: f.file.spaces, None: f.file.none}
		}
	}
	return out
}
