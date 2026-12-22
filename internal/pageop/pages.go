package pageop

import (
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A long list reaches a page in parts. Each ends at a number of items or at listPageBytes,
// whichever is first, and has a cursor for the next: where that begins and in which list. A
// part of another list than the one before is refused, so a page never joins two.

// listPageBytes is well under the 2 MiB a page may be given.
const listPageBytes = 1 << 20

var errCursor = pageapi.Errorf(pageapi.Invalid, "after is not the next of an earlier page")

func cursor(from int, id string) string { return strconv.Itoa(from) + "." + id }

func cutCursor(s string) (from int, id string, ok bool) {
	at, id, ok := strings.Cut(s, ".")
	from, err := strconv.Atoi(at)
	return from, id, ok && err == nil && from > 0 && id != ""
}

// checkAfter is nil for no cursor and for what looks like one.
func checkAfter(after string) error {
	if _, _, ok := cutCursor(after); after != "" && !ok {
		return errors.New("after is not the next of an earlier page")
	}
	return nil
}

// errMoved is a page that the one before does not lead to any more.
var errMoved = pageapi.Errorf(pageapi.Changed, "the list is another one since the page before: start again")

// afterItem is the cursor for what follows the item at from-1, for a list that changes by itself
// and is not kept: its id is the last item's, which has to be at its place when it is read on.
func afterItem(from int, item ...string) string { return cursor(from, digest(item...)) }

// digest is the id of a list that is made of parts.
func digest(parts ...string) string {
	sum := sha256.New()
	for _, p := range parts {
		sum.Write([]byte(strconv.Itoa(len(p)) + ":" + p))
	}
	return hex.EncodeToString(sum.Sum(nil)[:12])
}

// pageSize is how many of rest go on one page, at least one if there is any.
func pageSize[T any](rest []T, limit int) (int, error) {
	size := 0
	for n, item := range rest[:min(limit, len(rest))] {
		text, err := json.Marshal(item)
		if err != nil {
			return 0, err
		}
		if size += len(text) + 1; size > listPageBytes && n > 0 {
			return n, nil
		}
	}
	return min(limit, len(rest)), nil
}

// checkLimit checks a list's limit, and makes one that was left out usual. It holds a limit to
// its range itself, as a caller in the daemon does not go through the page's argument checks.
func checkLimit(limit *int, usual, most int) error {
	*limit = cmp.Or(*limit, usual)
	if *limit < 1 {
		return errors.New("limit is at least 1")
	}
	if *limit > most {
		return fmt.Errorf("limit is at most %d", most)
	}
	return nil
}
