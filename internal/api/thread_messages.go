package api

import "github.com/alexwaumann/code-foundry/internal/pageop"

// ThreadMessages are how the app's windows get what the thread store has, for the page
// operations, which fill their results from the same.
func ThreadMessages() pageop.ThreadMessages {
	return pageop.ThreadMessages{Thread: threadToProto, Item: itemToProto, Agents: threadAgentsToProto, Removed: removedToProto, Withheld: withheldThread}
}
