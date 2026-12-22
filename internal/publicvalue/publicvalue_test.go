package publicvalue_test

import (
	"strings"
	"testing"

	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/reflect/protoregistry"
	"google.golang.org/protobuf/types/dynamicpb"
	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicvalue"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

func TestOf(t *testing.T) {
	for _, tt := range []struct {
		value protoreflect.Enum
		want  string
	}{
		{v1.ThreadStatus_THREAD_STATUS_IDLE, "idle"},
		{v1.ThreadStatus_THREAD_STATUS_NEEDS_ATTENTION, "attention"},
		{v1.ThreadStatus_THREAD_STATUS_UNSPECIFIED, ""},
		{v1.ThreadStatus(99), ""},
		{v1.CheckConclusion_CHECK_CONCLUSION_TIMED_OUT, "timed-out"},
		{v1.DiffSide_DIFF_SIDE_LEFT, "base"},
		{v1.DiffSide_DIFF_SIDE_RIGHT, "head"},
		{v1.ToolCallStatus_TOOL_CALL_STATUS_ERROR, "failed"},
		{v1.SkillTier_SKILL_TIER_UNSPECIFIED, "public"},
	} {
		if got := publicvalue.Of(tt.value); got != tt.want {
			t.Errorf("%v is %q, want %q", tt.value, got, tt.want)
		}
	}
}

// Two values of one enum with one word could not be told apart, nor read back.
func TestWordsAreDistinct(t *testing.T) {
	protoregistry.GlobalTypes.RangeEnums(func(e protoreflect.EnumType) bool {
		if e.Descriptor().ParentFile().Package() != "codefoundry.v1" {
			return true
		}
		seen := map[string]protoreflect.Name{}
		for i := range e.Descriptor().Values().Len() {
			v := e.Descriptor().Values().Get(i)
			word := publicvalue.Of(dynamicpb.NewEnumType(e.Descriptor()).New(v.Number()))
			if word == "" && v.Number() != 0 {
				t.Errorf("%s has no word", v.Name())
			}
			if other, twice := seen[word]; twice {
				t.Errorf("%s and %s are both %q", other, v.Name(), word)
			}
			seen[word] = v.Name()
		}
		return true
	})
}

func TestParse(t *testing.T) {
	for word, want := range map[string]v1.ThreadSubscriptionCondition{
		"checks-done": v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_CHECKS_DONE,
		"attention":   v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_ATTENTION,
		"checks_done": 0,
		"":            0,
	} {
		if got := publicvalue.Parse[v1.ThreadSubscriptionCondition](word); got != want {
			t.Errorf("%q is %v, want %v", word, got, want)
		}
	}
}

// The stores and the database keep their words; what they say is translated, and back.
func TestStoredWords(t *testing.T) {
	for stored, want := range map[string]string{
		"checks_done": "checks-done", "TIMED_OUT": "timed-out", "daemon stopped": "daemon-stopped", "needs attention": "attention",
		"canceled": "cancelled", "followup": "follow-up", "needs": "attention", "merged": "merged", "": "",
		"pull_request": "pr", "pull-request": "pr",
	} {
		if got := publicvalue.Word(stored); got != want {
			t.Errorf("%q is %q, want %q", stored, got, want)
		}
	}
	for _, c := range append(thread.PullRequestConditions, thread.ThreadConditions...) {
		if got := publicvalue.Stored(publicvalue.Word(c), thread.PullRequestConditions); got != c {
			t.Errorf("%s comes back as %s", c, got)
		}
	}
	if got := publicvalue.Stored("nonsense", thread.PullRequestConditions); got != "nonsense" {
		t.Errorf("an unknown word became %q, and the store cannot refuse it", got)
	}
}

func TestJSON(t *testing.T) {
	got, err := publicvalue.JSON(&v1.PullRequest{
		Number: 7, Title: "a <b>", State: v1.PullRequestState_PULL_REQUEST_STATE_OPEN, UpdatedAt: &timestamppb.Timestamp{Seconds: 1},
		Checks: &v1.CheckRollup{Total: 1},
	})
	if err != nil {
		t.Fatal(err)
	}
	const want = `{"repoSlug":"","number":7,"title":"a <b>","author":"","headRef":"","headSha":"","baseRef":"","draft":false,`
	if len(got) < len(want) || string(got[:len(want)]) != want {
		t.Errorf("%s\nwant %s…", got, want)
	}
	for _, part := range []string{`"state":"open"`, `"updatedAt":"1970-01-01T00:00:01Z"`, `"checks":{"total":1,"passed":0,"failed":0,"pending":0,"skipped":0}`} {
		if !strings.Contains(string(got), part) {
			t.Errorf("%s lacks %s", got, part)
		}
	}
}

func TestCheckProvider(t *testing.T) {
	tests := []struct{ app, url, want string }{
		{"github-actions", "", "github-actions"},
		{"buildkite", "https://github.com/o/r/actions/runs/1", "buildkite"},
		{"", "https://github.com/o/r/actions/runs/1/job/2", "github-actions"},
		{"", "https://jenkins.example.com/job/x/1/", "status"},
		{"", "https://github.com/o/r/pull/1", "status"},
		{"", "", "status"},
	}
	for _, tt := range tests {
		if got := publicvalue.CheckProvider(tt.app, tt.url); got != tt.want {
			t.Errorf("CheckProvider(%q, %q) = %q, want %q", tt.app, tt.url, got, tt.want)
		}
	}
}
