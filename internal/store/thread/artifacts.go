package thread

import (
	"context"
	"encoding/json"
	"log/slog"
	"path/filepath"
	"strings"
)

// Creation evidence is separate from ownership. Only the projector of a
// live process holds this recorder. Neither a show nor a replay can use it.
type artifactRecorder interface {
	GeneratedID(ctx context.Context, path string) string
	RecordGeneration(ctx context.Context, path, priorID string, original *string, content string) error
}

type pendingWrite struct {
	path, name, priorID string
}

type artifactWrites struct {
	recorder artifactRecorder
	log      *slog.Logger
	pending  map[string]pendingWrite
}

func (a *artifactWrites) begin(id, name string, input []byte) {
	path := pageToolPath(name, input)
	if path == "" || id == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), pageRecordTimeout)
	defer cancel()
	prior := a.recorder.GeneratedID(ctx, path)
	// An edit can carry an existing identity, never establish one.
	if name != "Write" && prior == "" {
		return
	}
	if a.pending == nil {
		a.pending = make(map[string]pendingWrite)
	}
	a.pending[id] = pendingWrite{path, name, prior}
}

func (a *artifactWrites) finish(id string, call *ToolCall, result []byte, live bool) {
	w, ok := a.pending[id]
	if !ok {
		return
	}
	delete(a.pending, id)
	if !live || writtenPage(call) != w.path || call.Name != w.name {
		return
	}
	// Use the structured result before it is shortened for the log.
	// Never infer creation from the tool name or human-readable output.
	var out struct {
		Type, FilePath        string
		Content, OriginalFile *string
	}
	if json.Unmarshal(result, &out) != nil || filepath.Clean(out.FilePath) != w.path {
		return
	}
	var content string
	if w.name == "Write" {
		if out.Content == nil {
			return
		}
		switch out.Type {
		case "create":
			if out.OriginalFile != nil {
				return
			}
		case "update":
			if out.OriginalFile == nil || w.priorID == "" {
				return
			}
		default:
			return
		}
		content = *out.Content
	} else {
		if out.OriginalFile == nil {
			return
		}
		var valid bool
		content, valid = editedHTML(call, *out.OriginalFile)
		if !valid {
			return
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), pageRecordTimeout)
	defer cancel()
	if err := a.recorder.RecordGeneration(ctx, w.path, w.priorID, out.OriginalFile, content); err != nil {
		a.log.Debug("HTML artifact could not be verified", "path", w.path, "err", err)
	}
}

type htmlEdit struct {
	Old string  `json:"old_string"`
	New *string `json:"new_string"`
	All bool    `json:"replace_all"`
}

// Only carry identity for unambiguous edits whose expected output can be
// checked byte for byte. Bound expansion before allocating replacements.
func editedHTML(call *ToolCall, original string) (string, bool) {
	var in struct {
		htmlEdit
		Edits []htmlEdit `json:"edits"`
	}
	if json.Unmarshal([]byte(call.InputJSON), &in) != nil {
		return "", false
	}
	edits := in.Edits
	if call.Name == "Edit" {
		edits = []htmlEdit{in.htmlEdit}
	}
	if len(edits) == 0 {
		return "", false
	}
	for _, edit := range edits {
		if edit.Old == "" || edit.New == nil {
			return "", false
		}
		count := strings.Count(original, edit.Old)
		if count == 0 || (!edit.All && count != 1) {
			return "", false
		}
		const maxHTML = 16 << 20
		if growth := len(*edit.New) - len(edit.Old); growth > 0 && growth > (maxHTML-len(original))/count {
			return "", false
		}
		original = strings.ReplaceAll(original, edit.Old, *edit.New)
	}
	return original, true
}
