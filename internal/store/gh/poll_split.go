package gh

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

// Splitting the poll. GitHub gives one GraphQL request about 10s of server time and
// runs the searches in it one after another. Usually a search takes ~0.4s, so the whole
// poll is one request. At times (seen in the morning, on the first polls after the
// machine was away, for 15 to 90 minutes) every search takes 3-5s whatever it
// finds and however few results it asks for (measured 2026-12-02: 3.3s for a search
// with no results, 0.9s for a count), so four of them in one request get a 502 each
// time and asking for fewer results changes nothing. While that lasts the poll goes out
// as several requests, each with its own 10s: the viewer and the repositories, then one
// per search, then the stats counts a few at a time. Their answers are merged and
// decoded as one.

const (
	// splitAbove is how long an unsplit poll request may take before the next one is
	// split, ahead of the timeout.
	splitAbove = 7 * time.Second
	// rejoinBelow is how little time a split poll's requests must take together for the
	// next poll to go out as one request again. Split requests cost ~0.3s each on top
	// of what they compute, so the single request this allows takes well under it.
	rejoinBelow = 5 * time.Second
	// countsPerRequest is how many stats counts (first: 0 searches) one request of a
	// split poll carries.
	countsPerRequest = 4
)

// parts returns the requests a split poll sends, in order: each is p with only some of
// its top-level fields (pollPlan.only). A plan with at most one search is not split.
func (p *pollPlan) parts() []*pollPlan {
	var searches, counts []string
	base := map[string]bool{"searchAs": true, "contributions": true, followedAlias: true}
	for _, sec := range p.sections {
		searches = append(searches, sectionAlias(sec.name))
	}
	for i := range p.repos {
		base[repoAlias(i)] = true
	}
	if p.stats != nil {
		for k := range p.stats.months {
			counts = append(counts, monthAlias(k))
		}
		for i, r := range p.repos {
			for k := range r.months {
				counts = append(counts, repoMergedAlias(i, k))
			}
		}
	}
	if len(searches)+len(counts) <= 1 {
		return []*pollPlan{p}
	}
	part := func(only map[string]bool) *pollPlan {
		c := *p
		c.only = only
		return &c
	}
	var out []*pollPlan
	// The projects document is its searches and nothing else: no base request.
	if !p.projects {
		out = append(out, part(base))
	}
	for _, a := range searches {
		out = append(out, part(map[string]bool{a: true}))
	}
	for len(counts) > 0 {
		n := min(countsPerRequest, len(counts))
		only := map[string]bool{}
		for _, a := range counts[:n] {
			only[a] = true
		}
		out = append(out, part(only))
		counts = counts[n:]
	}
	return out
}

// callPlan sends plan as one request, or split (parts) while GitHub's searches are
// slow, and returns the data as one answer: the fields of every part, with the errors
// GitHub placed on any of them in one *PartialError. The send time is the first
// request's and the sequence the last one's: a detail fetched in between is taken as
// older than the fingerprints, so at worst it is fetched once more. An error that is
// not partial fails the whole plan.
func (s *Store) callPlan(ctx context.Context, name string, plan *pollPlan) (json.RawMessage, uint64, time.Time, error) {
	parts := []*pollPlan{plan}
	split := s.splitPoll[name]
	if split {
		parts = plan.parts()
	}
	var (
		merged  map[string]json.RawMessage
		partial PartialError
		seq     uint64
		start   time.Time
		took    time.Duration
		data    json.RawMessage
	)
	for i, part := range parts {
		doc, vars, err := part.build()
		if err != nil {
			return nil, 0, time.Time{}, err
		}
		d, q, at, err := s.callDocMeta(ctx, name, doc, vars)
		var pe *PartialError
		if err != nil && !errors.As(err, &pe) {
			return nil, 0, time.Time{}, err
		}
		took += s.opts.Now().Sub(at) // from the send: the wait for its turn is not GitHub's
		if pe != nil {
			partial.Errors = append(partial.Errors, pe.Errors...)
		}
		seq = q
		if i == 0 {
			start, data = at, d
		}
		if len(parts) == 1 {
			break
		}
		var top map[string]json.RawMessage
		if err := json.Unmarshal(d, &top); err != nil {
			return nil, 0, time.Time{}, fmt.Errorf("decode poll: %w", err)
		}
		if merged == nil {
			merged = top
			continue
		}
		for k, v := range top {
			// Every part carries the viewer and the rate limit: the first one's stay.
			if _, ok := merged[k]; !ok {
				merged[k] = v
			}
		}
	}
	if merged != nil {
		b, err := json.Marshal(merged)
		if err != nil {
			return nil, 0, time.Time{}, fmt.Errorf("merge poll: %w", err)
		}
		data = b
	}
	switch {
	case !split && took > splitAbove && len(plan.parts()) > 1:
		s.setSplitPoll(name, plan, true, "took", took.Round(time.Millisecond).String())
	case split && took < rejoinBelow:
		s.setSplitPoll(name, plan, false, "took", took.Round(time.Millisecond).String())
	}
	if len(partial.Errors) > 0 {
		return data, seq, start, &partial
	}
	return data, seq, start, nil
}

// setSplitPoll turns splitting of the document name on or off (worker only). The
// dashboard poll and the project lists each go by their own requests.
func (s *Store) setSplitPoll(name string, plan *pollPlan, on bool, attrs ...any) {
	if s.splitPoll[name] == on {
		return
	}
	s.splitPoll[name] = on
	attrs = append([]any{"query", name}, attrs...)
	if on {
		s.log.Info("gh searches are slow; splitting the poll into one request per search", attrs...)
		return
	}
	// Sizes halved while a single search took 10s say nothing about now.
	for _, sec := range plan.sections {
		delete(s.searchFirst, sec.name)
	}
	s.log.Info("gh searches are fast again; the poll is one request", attrs...)
}

// pollTimedOut answers a 502/504 on a request of plan (the document name) and reports
// whether the next try asks for less, so it is worth making at once: the first timeout
// splits the poll, and one of a poll already split (a single search took 10s) halves
// the searches.
func (s *Store) pollTimedOut(name string, plan *pollPlan) bool {
	if !s.splitPoll[name] && len(plan.parts()) > 1 {
		s.setSplitPoll(name, plan, true, "after", "a timeout")
		return true
	}
	return s.shrinkSearches(plan)
}
