package dictation

import (
	"testing"
	"time"
)

func TestMeter(t *testing.T) {
	now := time.Unix(0, 0)
	var got []Progress
	m := newMeter(func() time.Time { return now }, 100, 10_000, func(p Progress) { got = append(got, p) })
	// Bytes every 50 ms at 10 KB/s: reported every 250 ms only.
	have := int64(100)
	for range 20 {
		now = now.Add(50 * time.Millisecond)
		have += 500
		m.add(have)
	}
	m.flush(have)
	// The first report, one per 250 ms of the second, and the final one.
	if len(got) != 1+4+1 {
		t.Fatalf("reports %d: %+v", len(got), got)
	}
	if got[0].Received != 100 || got[0].BytesPerSecond != 0 {
		t.Errorf("first %+v", got[0])
	}
	if last := got[len(got)-1]; last.Received != have || last.Total != 10_000 || last.BytesPerSecond != 10_000 {
		t.Errorf("last %+v", last)
	}
}
