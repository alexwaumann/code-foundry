package api

import (
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/reflect/protoreflect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk"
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
	Group  string      `json:"group"`
	Field  string      `json:"field"`
	Fields eventFields `json:"fields"`
}

// ArtifactEventSources returns the reviewed subset of the public SDK event
// catalog. mockgen shares this exact field list with the development daemon.
func ArtifactEventSources() map[string]artifactEventSource {
	thread := leaves("id", "name", "status", "model", "statusReason", "branch", "projectId", "createdAt", "lastActivityAt", "archivedAt", "pinned")
	pending := leaves("threadId", "seq")
	pending["pending"] = leaves("requestId", "itemId", "question", "toolName", "fromThreadId")
	project := leaves("id", "name", "path", "githubSlug")
	workspace := leaves("id", "name", "members", "rootPath")
	op := leaves("id", "kind", "state", "worktreePath", "projectId", "branch", "queuedAt", "startedAt", "finishedAt", "durationMs")
	action := leaves("id", "projectId", "name", "icon", "inTerminal", "onWorktreeCreate", "position")
	run := leaves("id", "actionId", "actionName", "projectId", "mode", "state", "exitCode", "startedAt", "finishedAt", "trigger")
	pkg := leaves("name", "displayName", "version", "state", "enabled", "needsConsent", "updateAvailable", "updateVersion")
	changed := leaves("repoSlug", "number", "url", "headRef")
	changed["changes"] = leaves("kind")
	reviewed := map[string]artifactEventSource{
		"threads": {"threads.read", "threadList", eventFields{
			"snapshot": {"threads": thread}, "updated": thread, "removedId": nil,
		}},
		"thread": {"threads.read", "thread", eventFields{
			"pendingSnapshot": {"threads": pending}, "pending": pending,
		}},
		"project": {"projects.read", "project", eventFields{
			"snapshot": {"projects": project}, "projectUpdated": project, "projectRemovedId": nil,
			"worktreeUpdated":       leaves("projectId", "path", "branch", "head", "isMain", "detached"),
			"worktreeRemoved":       leaves("projectId", "path"),
			"worktreeDetailUpdated": leaves("projectId", "path", "computedAt"),
			"worktreeFilesChanged":  leaves("projectId", "path", "truncated"),
		}},
		"workspace": {"projects.read", "workspace", eventFields{
			"snapshot": {"workspaces": workspace}, "updated": workspace, "removedId": nil,
		}},
		"gitops": {"projects.read", "gitops", eventFields{
			"snapshot": {"ops": op}, "queued": op, "started": op, "finished": op,
		}},
		"action": {"projects.read", "action", eventFields{
			"snapshot": {"actions": action, "runs": run}, "updated": action, "removedId": nil,
			"runUpdated": run, "runRemovedId": nil,
			"runFinished": leaves("runId", "actionId", "actionName", "projectId", "exitCode", "mode", "trigger"),
		}},
		"gh": {"pr.read", "gh", eventFields{
			"viewerUpdated": leaves("fetchedAt"), "dashboardUpdated": leaves("fetchedAt"),
			"repoActivityUpdated":       leaves("repoSlug", "fetchedAt"),
			"branchPullRequestsUpdated": leaves("repoSlug", "headRef", "fetchedAt"),
			"polled":                    leaves("fetchedAt", "projectsFetchedAt"),
			"pullRequestDetailUpdated":  leaves("repoSlug", "number"), "pullRequestChanged": changed,
		}},
		"settings": {"app.read", "settings", eventFields{"snapshot": leaves("revision", "restartPending")}},
		"update": {"app.read", "update", eventFields{
			"status": leaves("state", "currentVersion", "enabled", "checking", "lastCheckedAt", "latestVersion", "targetVersion", "channel"),
		}},
		"plugin": {"app.read", "plugin", eventFields{
			"snapshot": {"plugins": pkg}, "updated": pkg, "removedName": nil, "availabilityEpoch": nil, "registryEpoch": nil,
			"installProgress": leaves("name", "version", "phase", "bytes"),
		}},
	}
	sources := map[string]artifactEventSource{}
	for _, group := range pluginsdk.Capabilities() {
		for _, name := range group.Events {
			if src, ok := reviewed[name]; ok && src.Group == group.Name {
				sources[name] = src
			}
		}
	}
	return sources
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
	out := &v1.Event{}
	if !projectEventFields(out.ProtoReflect().Mutable(field).Message(), src.Get(field).Message(), s.Fields) {
		return nil, nil
	}
	return protojson.Marshal(out)
}
