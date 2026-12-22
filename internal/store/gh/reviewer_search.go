package gh

import (
	"cmp"
	"fmt"
	"maps"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"
)

// The reviewer picker's search of several words. GitHub's assignableUsers(query:)
// matches the whole string against the login and the stored profile name, so "jane doe"
// finds nobody whose name is stored as "Doe, Jane". ReviewerCandidates asks for each
// word as well (aliased fields of the same document) and keeps the users matching every
// word, best matches first.
//
// For repositories with <=100 assignable users (!hasNextPage), the store caches the full
// list per repository slug for assignableCacheTTL (bounded LRU) along with each pull
// request's author and pending review requests, so subsequent search keystrokes filter
// locally with zero GitHub requests. Huge repositories (hasNextPage == true) fall back
// cleanly to the GraphQL query.

// reviewerSearchMaxTokens caps the words a search asks for on their own: one aliased
// assignableUsers field each (t0..t3 in reviewer_candidates.graphql).
const (
	reviewerSearchMaxTokens = 4
	reviewerSearchLimit     = 20

	assignableCacheTTL  = 10 * time.Minute
	assignableCacheMax  = 64
	prReviewersCacheTTL = 2 * time.Minute
	prReviewersCacheMax = 64
)

type repoAssignableEntry struct {
	users     []ReviewerCandidate
	truncated bool
	fetchedAt time.Time
	seq       uint64
}

type prReviewersEntry struct {
	author    string // lower-cased login
	requested []ReviewerCandidate
	fetchedAt time.Time
	seq       uint64
	// found are those that the searches for this pull request brought, by lower-cased login:
	// the answer to a review request has no names.
	found map[string]ReviewerCandidate
	// written: requested is what a review request or a review of this store left, and asOf the
	// pull request's updatedAt by GitHub's answer to it (zero when it did not say).
	written bool
	asOf    time.Time
	// old: the pull request has changed since, so only its author and who was found are known.
	old bool
}

// reviewerCache caches assignable users per repository slug and pending review requests
// per pull request, both bounded by LRU and TTL. The zero value is ready to use.
type reviewerCache struct {
	mu    sync.Mutex
	repos map[string]*repoAssignableEntry
	prs   map[fullKey]*prReviewersEntry
	prGen map[fullKey]uint64
	seq   uint64
}

func (c *reviewerCache) repo(slug string, now time.Time) (users []ReviewerCandidate, truncated, ok bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	e, found := c.repos[slug]
	if !found || now.Sub(e.fetchedAt) >= assignableCacheTTL {
		return nil, false, false
	}
	c.seq++
	e.seq = c.seq
	return e.users, e.truncated, true
}

func (c *reviewerCache) putRepo(slug string, users []ReviewerCandidate, truncated bool, now time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.repos == nil {
		c.repos = map[string]*repoAssignableEntry{}
	}
	c.seq++
	var cp []ReviewerCandidate
	if !truncated {
		cp = slices.Clone(users)
	}
	c.repos[slug] = &repoAssignableEntry{
		users:     cp,
		truncated: truncated,
		fetchedAt: now,
		seq:       c.seq,
	}
	for len(c.repos) > assignableCacheMax {
		var oldest string
		var minSeq uint64
		first := true
		for k, e := range c.repos {
			if k != slug && (first || e.seq < minSeq) {
				oldest, minSeq, first = k, e.seq, false
			}
		}
		if first {
			return
		}
		delete(c.repos, oldest)
	}
}

func (c *reviewerCache) pr(k fullKey, now time.Time) (author string, requested []ReviewerCandidate, ok bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	e, found := c.prs[k]
	if !found || e.old || now.Sub(e.fetchedAt) >= prReviewersCacheTTL {
		return "", nil, false
	}
	c.seq++
	e.seq = c.seq
	return e.author, slices.Clone(e.requested), true
}

func (c *reviewerCache) prGeneration(k fullKey) uint64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.prGen[k]
}

func (c *reviewerCache) putPR(k fullKey, gen uint64, author string, requested, found []ReviewerCandidate, now time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.prGen[k] != gen {
		return // invalidated while the fetch was in flight
	}
	if c.prs == nil {
		c.prs = map[fullKey]*prReviewersEntry{}
	}
	known := map[string]ReviewerCandidate{}
	if old := c.prs[k]; old != nil {
		known = maps.Clone(old.found)
	}
	for _, r := range slices.Concat(requested, found) {
		known[strings.ToLower(r.Login)] = r
	}
	c.seq++
	c.prs[k] = &prReviewersEntry{
		author:    author,
		requested: slices.Clone(requested),
		fetchedAt: now,
		seq:       c.seq,
		found:     known,
	}
	for len(c.prs) > prReviewersCacheMax {
		var oldest fullKey
		var minSeq uint64
		first := true
		for key, e := range c.prs {
			if key != k && (first || e.seq < minSeq) {
				oldest, minSeq, first = key, e.seq, false
			}
		}
		if first {
			return
		}
		delete(c.prs, oldest)
	}
}

// written returns k's pending requests as a review request or a review of this store left them;
// ok is false when none did lately, or something was read or written since.
func (c *reviewerCache) written(k fullKey, now time.Time) (requested []ReviewerCandidate, ok bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	e := c.prs[k]
	if e == nil || e.old || !e.written || now.Sub(e.fetchedAt) >= prReviewersCacheTTL {
		return nil, false
	}
	return slices.Clone(e.requested), true
}

// wrote puts in the pending requests that the answer to a review request lists. Who has not
// come up before has no name here, so the next read asks for them then.
func (c *reviewerCache) wrote(k fullKey, pending []Reviewer, now, asOf time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	e := c.prs[k]
	c.invalidateLocked(k)
	if e == nil {
		return
	}
	found := maps.Clone(e.found)
	if repo := c.repos[k.slug]; repo != nil {
		for _, u := range repo.users {
			found[strings.ToLower(u.Login)] = u
		}
	}
	requested := make([]ReviewerCandidate, 0, len(pending))
	for _, r := range pending {
		u, ok := found[strings.ToLower(r.Login)]
		if !ok {
			return
		}
		u.Requested = true
		requested = append(requested, u)
	}
	slices.SortStableFunc(requested, func(a, b ReviewerCandidate) int {
		return strings.Compare(strings.ToLower(a.Login), strings.ToLower(b.Login))
	})
	c.seq++
	c.prs[k] = &prReviewersEntry{author: e.author, requested: requested, fetchedAt: now, seq: c.seq, found: e.found, written: true, asOf: asOf}
}

// reviewed takes out the request that a review of login's answered. left is how many are pending
// after it by GitHub's answer, nil if that did not say. Where the rest are not that many, as when
// the review was for a team too, the next read asks for them.
func (c *reviewerCache) reviewed(k fullKey, login string, left *int, now, asOf time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	e := c.prs[k]
	known := e != nil && !e.old && now.Sub(e.fetchedAt) < prReviewersCacheTTL
	c.invalidateLocked(k)
	if e == nil || left == nil || *left > 0 && !known {
		return
	}
	requested := slices.DeleteFunc(slices.Clone(e.requested), func(r ReviewerCandidate) bool {
		return *left == 0 || r.Kind != ReviewerTeam && strings.EqualFold(r.Login, login)
	})
	if len(requested) != *left {
		return
	}
	c.seq++
	c.prs[k] = &prReviewersEntry{author: e.author, requested: requested, fetchedAt: now, seq: c.seq, found: e.found, written: true, asOf: asOf}
}

// moved is for a poll that found k changed since its detail was fetched, updatedAt being when
// by the poll. What a write of this store left stays unless the poll tells of a change after
// the write: one right after it finds the change the write made, which its answer has.
func (c *reviewerCache) moved(k fullKey, updatedAt time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if e := c.prs[k]; e != nil && e.written && !e.old && !e.asOf.IsZero() && !updatedAt.IsZero() && !updatedAt.After(e.asOf) {
		return
	}
	c.invalidateLocked(k)
}

func (c *reviewerCache) invalidatePR(k fullKey) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.invalidateLocked(k)
}

func (c *reviewerCache) invalidateLocked(k fullKey) {
	if c.prGen == nil {
		c.prGen = map[fullKey]uint64{}
	}
	c.prGen[k]++
	if e := c.prs[k]; e != nil {
		e.old = true
	}
}

// localReviewerCandidates answers a non-empty reviewer search against the cached
// repository assignable users without hitting GitHub.
func localReviewerCandidates(author string, requested, assignable []ReviewerCandidate, query string) ReviewerCandidates {
	seen := make(map[string]bool, len(requested)+1)
	if author != "" {
		seen[author] = true
	}
	for _, r := range requested {
		seen[strings.ToLower(r.Login)] = true
	}
	pool := make([]ReviewerCandidate, 0, len(assignable))
	for _, u := range assignable {
		key := strings.ToLower(u.Login)
		if u.Login == "" || seen[key] {
			continue
		}
		seen[key] = true
		pool = append(pool, u)
	}
	tokens := reviewerSearchTokens(query)
	var others []ReviewerCandidate
	if len(foldTokens(tokens)) > 0 {
		others = filterReviewerSearch(pool, tokens)
	} else if q := strings.ToLower(query); q != "" {
		for _, u := range pool {
			if strings.Contains(strings.ToLower(u.Login), q) || strings.Contains(strings.ToLower(u.Name), q) {
				others = append(others, u)
			}
		}
		slices.SortStableFunc(others, func(a, b ReviewerCandidate) int {
			return strings.Compare(strings.ToLower(a.Login), strings.ToLower(b.Login))
		})
	}
	more := len(others) > reviewerSearchLimit
	if more {
		others = others[:reviewerSearchLimit]
	}
	out := make([]ReviewerCandidate, 0, len(requested)+len(others))
	out = append(out, requested...)
	out = append(out, others...)
	return ReviewerCandidates{Candidates: out, More: more}
}

// reviewerSearchTokens splits a search into its words: on whitespace and commas, empty
// pieces dropped, at most reviewerSearchMaxTokens.
func reviewerSearchTokens(query string) []string {
	f := strings.FieldsFunc(query, func(r rune) bool { return r == ',' || unicode.IsSpace(r) })
	if len(f) > reviewerSearchMaxTokens {
		f = f[:reviewerSearchMaxTokens]
	}
	return f
}

// foldSearch lowercases s and drops everything but letters and digits, so "Doe, Jane",
// "jane-doe" and "O'Brien" compare by their letters.
func foldSearch(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(s) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// foldTokens folds each token, dropping those with no letter or digit (they would
// match anyone).
func foldTokens(tokens []string) []string {
	out := make([]string, 0, len(tokens))
	for _, t := range tokens {
		if f := foldSearch(t); f != "" {
			out = append(out, f)
		}
	}
	return out
}

// Match quality, best first.
const (
	rankLoginPrefix = iota // the login starts with one of the words
	rankNamePrefix         // every word starts a word of the name
	rankContains           // every word is somewhere in the login or the name
)

// reviewerSearchRank reports whether the login or the name contains every folded token
// (each in either one), and how well: one of the rank constants.
func reviewerSearchRank(login, name string, tokens []string) (int, bool) {
	l, n := foldSearch(login), foldSearch(name)
	for _, t := range tokens {
		if !strings.Contains(l, t) && !strings.Contains(n, t) {
			return 0, false
		}
	}
	for _, t := range tokens {
		if strings.HasPrefix(l, t) {
			return rankLoginPrefix, true
		}
	}
	// Name words split on whitespace and punctuation, apostrophes kept ("O'Brien").
	words := strings.FieldsFunc(name, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) && r != '\'' })
	for i, w := range words {
		words[i] = foldSearch(w)
	}
	for _, t := range tokens {
		if !slices.ContainsFunc(words, func(w string) bool { return strings.HasPrefix(w, t) }) {
			return rankContains, true
		}
	}
	return rankNamePrefix, true
}

// filterReviewerSearch keeps the candidates matching every token, ordered by match
// quality, then by login (case-insensitive).
func filterReviewerSearch(cands []ReviewerCandidate, tokens []string) []ReviewerCandidate {
	folded := foldTokens(tokens)
	type ranked struct {
		c    ReviewerCandidate
		rank int
	}
	var keep []ranked
	for _, c := range cands {
		if r, ok := reviewerSearchRank(c.Login, c.Name, folded); ok {
			keep = append(keep, ranked{c, r})
		}
	}
	slices.SortStableFunc(keep, func(a, b ranked) int {
		return cmp.Or(cmp.Compare(a.rank, b.rank), strings.Compare(strings.ToLower(a.c.Login), strings.ToLower(b.c.Login)))
	})
	out := make([]ReviewerCandidate, 0, len(keep))
	for _, k := range keep {
		out = append(out, k.c)
	}
	return out
}

// reviewerCandidatesVars are the ReviewerCandidates document's variables: search is set
// only for a non-empty query, and s0..s3 (with q0..q3) only for a query of several
// words, one per word.
func reviewerCandidatesVars(owner, name string, number int, query string) map[string]any {
	return reviewerCandidatesVarsWith(owner, name, number, query, false, query != "")
}

func reviewerCandidatesVarsWith(owner, name string, number int, query string, fetchAll, doSearch bool) map[string]any {
	v := map[string]any{
		"owner":  owner,
		"name":   name,
		"number": number,
		"query":  query,
		"search": doSearch,
		"all":    fetchAll,
	}
	var tokens []string
	if doSearch {
		tokens = reviewerSearchTokens(query)
		if len(tokens) < 2 {
			tokens = nil
		}
	}
	for i := range reviewerSearchMaxTokens {
		q := ""
		if i < len(tokens) {
			q = tokens[i]
		}
		v[fmt.Sprintf("q%d", i)] = q
		v[fmt.Sprintf("s%d", i)] = q != ""
	}
	return v
}
