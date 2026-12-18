package publicrecord_test

import (
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
)

// The search service's words become the read's: a stopped search is cancelled.
func TestSearchEntryWords(t *testing.T) {
	e := publicrecord.SearchEntry(&v1.SearchEntry{
		Id: "q-1", Mode: v1.SearchMode_SEARCH_MODE_AGENT, Status: v1.SearchStatus_SEARCH_STATUS_STOPPED,
		Hits:  []*v1.AgentSearchHit{{N: 1, Speaker: v1.SearchSpeaker_SEARCH_SPEAKER_ASSISTANT}},
		Steps: []*v1.AgentSearchStep{{Kind: v1.AgentSearchStepKind_AGENT_SEARCH_STEP_KIND_READ}},
	})
	if e.Mode != "agent" || e.Status != "cancelled" || e.Hits[0].Speaker != "assistant" || e.Steps[0].Kind != "read" {
		t.Errorf("mode %q, status %q, speaker %q, step kind %q; want agent, cancelled, assistant, read", e.Mode, e.Status, e.Hits[0].Speaker, e.Steps[0].Kind)
	}
	for _, s := range []v1.SearchStatus{v1.SearchStatus_SEARCH_STATUS_RUNNING, v1.SearchStatus_SEARCH_STATUS_DONE, v1.SearchStatus_SEARCH_STATUS_FAILED} {
		if got := publicrecord.SearchEntry(&v1.SearchEntry{Status: s}).Status; got == "" {
			t.Errorf("%v has no word", s)
		}
	}
}
