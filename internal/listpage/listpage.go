// Package listpage cuts a list that has the latest change first into pages.
package listpage

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
)

// After is the page of list that comes after the cursor after ("" for the first), with at most
// limit of it, and the cursor of the page that follows ("" after the last). list has the latest
// change first and those of the same time by id, and key is one's last change and id. The cursor
// is where a page ended, not an index, so what comes, goes or changes meanwhile moves nothing
// that follows it into another page.
func After[T any](list []T, key func(T) (time.Time, string), after string, limit int) (page []T, next string, err error) {
	start := 0
	if after != "" {
		at, id, err := parse(after)
		if err != nil {
			return nil, "", err
		}
		for start < len(list) {
			t, other := key(list[start])
			if t.Before(at) || t.Equal(at) && other > id {
				break
			}
			start++
		}
	}
	end := min(len(list), start+limit)
	if end < len(list) && end > start {
		t, id := key(list[end-1])
		next = fmt.Sprintf("%d.%s", t.UnixNano(), id)
	}
	return list[start:end], next, nil
}

func parse(s string) (time.Time, string, error) {
	at, id, ok := strings.Cut(s, ".")
	nanos, err := strconv.ParseInt(at, 10, 64)
	if !ok || err != nil || id == "" {
		return time.Time{}, "", errors.New("after is not the next of a page of this list")
	}
	return time.Unix(0, nanos), id, nil
}
