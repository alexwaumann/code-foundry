package pageop

import (
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// calmly is how long a watch of something that moves in bursts waits between two reads.
const calmly = 100 * time.Millisecond

// calm is changes at most once each calmly.
func calm(changes ...plugin.Change) plugin.Change { return plugin.Paced(calmly, changes...) }
