package pageop

import (
	"time"

	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// ThreadSummary is a thread as thread.get, thread.list and the app's thread events give it.
func ThreadSummary(t *v1.Thread) pageapi.ThreadSummary { return publicrecord.Thread(t) }

// threadTokens is the sum of the buckets, none without any.
func threadTokens(buckets []*v1.UsageBucket) *pageapi.ThreadTokens {
	return publicrecord.Tokens(buckets)
}

// timeOf is a message's time, zero for none.
func timeOf(t *timestamppb.Timestamp) time.Time { return publicrecord.Time(t) }
