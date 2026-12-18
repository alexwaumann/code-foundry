package command

import (
	"fmt"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// emberConsolidationLine is ember.status's line about what Ember's memory consolidations cost:
// "consolidation cost: last $0.12 (17.0K in, 800 out), $0.31 over 3 calls"; "" for none.
func emberConsolidationLine(v *pageapi.EmberConsolidationUse) string {
	if v == nil {
		return ""
	}
	calls := "calls"
	if v.Total.Calls == 1 {
		calls = "call"
	}
	return fmt.Sprintf("consolidation cost: last %s (%s in, %s out), %s over %d %s\n", formatUSD(v.Last.CostUSD),
		compactTokens(int64(v.Last.InputTokens)), compactTokens(int64(v.Last.OutputTokens)), formatUSD(v.Total.CostUSD), v.Total.Calls, calls)
}
