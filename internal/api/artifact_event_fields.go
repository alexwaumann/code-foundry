package api

import (
	"fmt"
	"reflect"

	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protoreflect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// A nil leaf permits a scalar or timestamp, never an arbitrary submessage.
// The same projection applies to initial snapshots, resyncs and live updates.
type eventFields map[string]eventFields

func leaves(names ...string) eventFields {
	out := eventFields{}
	for _, name := range names {
		out[name] = nil
	}
	return out
}

type artifactEventSource struct {
	Field  string      `json:"field"`
	Fields eventFields `json:"fields"`
	// Results are the changes whose value is what a read returns, with the name of that
	// result's type, so that a page can follow a list it has read.
	Results map[string]string `json:"results,omitempty"`
}

// pageResult is m as a page reads it, nil for a message that no read is about.
func pageResult(m proto.Message) any {
	switch m := m.(type) {
	case *v1.ThreadListSnapshot:
		return pageop.ThreadListResult(m.GetThreads())
	case *v1.Thread:
		return pageop.ThreadSummary(m)
	case *v1.ProjectSnapshot:
		return pageop.ProjectListResult(m.GetProjects())
	case *v1.Project:
		return pageop.ProjectSummary(m)
	case *v1.WorkspaceSnapshot:
		return pageop.WorkspaceListResult(m.GetWorkspaces())
	case *v1.Workspace:
		return pageop.WorkspaceSummary(m)
	}
	return nil
}

func results(changes map[string]proto.Message) map[string]string {
	out := map[string]string{}
	for name, m := range changes {
		out[name] = reflect.TypeOf(pageResult(m)).Name()
	}
	return out
}

// ArtifactEventSources are the event sources an HTML page may follow, with the
// fields it gets of each. mockgen shares this exact field list with the development daemon.
func ArtifactEventSources() map[string]artifactEventSource {
	pending := leaves("threadId", "seq")
	pending["pending"] = leaves("requestId", "itemId", "question", "toolName", "fromThreadId")
	op := leaves("id", "kind", "state", "worktreePath", "projectId", "branch", "queuedAt", "startedAt", "finishedAt", "durationMs")
	action := leaves("id", "projectId", "name", "icon", "inTerminal", "onWorktreeCreate", "position")
	run := leaves("id", "actionId", "actionName", "projectId", "mode", "state", "exitCode", "startedAt", "finishedAt", "trigger")
	pkg := leaves("name", "displayName", "version", "state", "enabled", "needsConsent", "updateAvailable", "updateVersion")
	changed := leaves("repoSlug", "number", "url", "headRef")
	changed["changes"] = leaves("kind")
	return map[string]artifactEventSource{
		"threads": {Field: "threadList", Fields: leaves("removedId"),
			Results: results(map[string]proto.Message{"snapshot": &v1.ThreadListSnapshot{}, "updated": &v1.Thread{}})},
		"thread": {Field: "thread", Fields: eventFields{
			"pendingSnapshot": {"threads": pending}, "pending": pending,
		}},
		"project": {Field: "project", Fields: eventFields{
			"projectRemovedId":      nil,
			"worktreeUpdated":       leaves("projectId", "path", "branch", "head", "isMain", "detached"),
			"worktreeRemoved":       leaves("projectId", "path"),
			"worktreeDetailUpdated": leaves("projectId", "path", "computedAt"),
			"worktreeFilesChanged":  leaves("projectId", "path", "truncated"),
		}, Results: results(map[string]proto.Message{"snapshot": &v1.ProjectSnapshot{}, "projectUpdated": &v1.Project{}})},
		"workspace": {Field: "workspace", Fields: leaves("removedId"),
			Results: results(map[string]proto.Message{"snapshot": &v1.WorkspaceSnapshot{}, "updated": &v1.Workspace{}})},
		"gitops": {Field: "gitops", Fields: eventFields{
			"snapshot": {"ops": op}, "queued": op, "started": op, "finished": op,
		}},
		"action": {Field: "action", Fields: eventFields{
			"snapshot": {"actions": action, "runs": run}, "updated": action, "removedId": nil,
			"runUpdated": run, "runRemovedId": nil,
			"runFinished": leaves("runId", "actionId", "actionName", "projectId", "exitCode", "mode", "trigger"),
		}},
		"gh": {Field: "gh", Fields: eventFields{
			"viewerUpdated": leaves("fetchedAt"), "dashboardUpdated": leaves("fetchedAt"),
			"repoActivityUpdated":       leaves("repoSlug", "fetchedAt"),
			"branchPullRequestsUpdated": leaves("repoSlug", "headRef", "fetchedAt"),
			"polled":                    leaves("fetchedAt", "projectsFetchedAt"),
			"pullRequestDetailUpdated":  leaves("repoSlug", "number"), "pullRequestChanged": changed,
		}},
		"settings": {Field: "settings", Fields: eventFields{"snapshot": leaves("revision", "restartPending")}},
		"update": {Field: "update", Fields: eventFields{
			"status": leaves("state", "currentVersion", "enabled", "checking", "lastCheckedAt", "latestVersion", "targetVersion", "channel"),
		}},
		"plugin": {Field: "plugin", Fields: eventFields{
			"snapshot": {"plugins": pkg}, "updated": pkg, "removedName": nil, "availabilityEpoch": nil, "registryEpoch": nil,
			"installProgress": leaves("name", "version", "phase", "bytes"),
		}},
	}
}

// Copy into a fresh message before encoding. The original belongs to the
// shared event hub. In particular, never serialize settings, command output,
// plugin configuration or entire thread records into a document's response.
func projectEventFields(dst, src protoreflect.Message, fields eventFields) bool {
	copied := false
	src.Range(func(fd protoreflect.FieldDescriptor, v protoreflect.Value) bool {
		sub, ok := fields[fd.JSONName()]
		if !ok || fd.IsMap() {
			return true
		}
		scalar := fd.Message() == nil || fd.Message().FullName() == "google.protobuf.Timestamp"
		if (sub == nil) != scalar {
			return true
		}
		switch {
		case fd.IsList():
			target, list := dst.Mutable(fd).List(), v.List()
			for i := 0; i < list.Len(); i++ {
				elem := list.Get(i)
				if scalar {
					target.Append(elem)
				} else {
					projectEventFields(target.AppendMutable().Message(), elem.Message(), sub)
				}
			}
		case scalar:
			dst.Set(fd, v)
		default:
			projectEventFields(dst.Mutable(fd).Message(), v.Message(), sub)
		}
		copied = true
		return true
	})
	return copied
}

func (s artifactEventSource) encode(ev *v1.Event) ([]byte, error) {
	// Unknown variants (including relaunch requests) produce no event.
	src := ev.ProtoReflect()
	field := src.Descriptor().Fields().ByJSONName(s.Field)
	if field == nil || !src.Has(field) {
		return nil, nil
	}
	change := src.Get(field).Message()
	for name := range s.Results {
		fd := change.Descriptor().Fields().ByJSONName(name)
		if !change.Has(fd) {
			continue
		}
		value, err := plugin.EncodeResult(pageResult(change.Get(fd).Message().Interface()), name)
		if err != nil {
			return nil, err
		}
		return fmt.Appendf(nil, `{%q:{%q:%s}}`, s.Field, name, value), nil
	}
	out := &v1.Event{}
	if !projectEventFields(out.ProtoReflect().Mutable(field).Message(), change, s.Fields) {
		return nil, nil
	}
	return protojson.Marshal(out)
}
