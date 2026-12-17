package notification

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
)

// MaxClosedPage is how many closed notifications one page has at most.
const MaxClosedPage = 500

// ClosedPage is the page of closed that comes after the cursor after ("" for the first), with at
// most limit of them, and the cursor of the page that follows it ("" after the last). closed is in
// the order List gives them, the latest change first, and key is a notification's last change and
// id. The cursor is where a page ended, not an index, so a notification that closes or changes
// meanwhile moves none of those that follow it into another page.
func ClosedPage[T any](closed []T, key func(T) (time.Time, string), after string, limit int) (page []T, next string, err error) {
	start := 0
	if after != "" {
		at, id, err := parseCursor(after)
		if err != nil {
			return nil, "", err
		}
		for start < len(closed) {
			t, nid := key(closed[start])
			if t.Before(at) || t.Equal(at) && nid > id {
				break
			}
			start++
		}
	}
	end := min(len(closed), start+limit)
	if end < len(closed) && end > start {
		t, id := key(closed[end-1])
		next = fmt.Sprintf("%d.%s", t.UnixNano(), id)
	}
	return closed[start:end], next, nil
}

func parseCursor(s string) (time.Time, string, error) {
	at, id, ok := strings.Cut(s, ".")
	nanos, err := strconv.ParseInt(at, 10, 64)
	if !ok || err != nil || id == "" {
		return time.Time{}, "", errors.New("after is not the next of a page of notification.list")
	}
	return time.Unix(0, nanos), id, nil
}
