//go:build mcp

package main

import (
	"errors"
	"time"
)

// AppKit and WebKit drop input without a word: a first click on a window that they do not take
// for the active one, a key while nothing has the keyboard. A result built on input that never
// arrived is worse than none, so each document counts what it gets and a command fails unless its
// own was counted. WebKit also hands a page its keys one by one, behind everything else that was
// asked of it, so this is how a command knows that the last one is there.

// driveCount makes a document count, once, and says how many of each kind it has so far. null
// when counting there proves nothing: a document whose scripts are off, and one that hands the
// input on to a frame in it.
const driveCount = `
	const seen = window.__cfDriveSeen ??= (() => {
		const seen = {};
		for (const kind of ["pointerdown", "pointerup", "keydown", "keyup", "wheel", "cfdrive"]) {
			addEventListener(kind, () => { seen[kind] = (seen[kind] ?? 0) + 1; }, { capture: true, passive: true });
		}
		dispatchEvent(new Event("cfdrive"));
		return seen;
	})();
	const target = at ? document.elementFromPoint(at.x, at.y) : document.activeElement;
	return seen.cfdrive && target?.tagName !== "IFRAME" ? seen : null;`

// driveCounted reads it again: null once the input has taken the page elsewhere.
const driveCounted = `return window.__cfDriveSeen ?? null;`

type driveCounts map[string]int

// driveInput is what a command expects to be counted: n of first, then n of last, which a page
// can miss when the first one moves the keyboard or opens a menu.
type driveInput struct {
	first, last string
	n           int
}

// driveChordInput is what a chord's keys must be counted as. A held key is counted each time,
// unless it has modifiers: the app may take its own chord before any other listener of a page,
// so there only the modifiers are sure, and they go down before the held key and up after it.
func driveChordInput(events []driveEvent) driveInput {
	downs, modified := 0, false
	for _, event := range events {
		switch event.Type {
		case "keyDown":
			downs++
		case "flags":
			modified = true
		}
	}
	if downs > 1 && !modified {
		return driveInput{"keydown", "keydown", downs} // it comes up once
	}
	return driveInput{"keydown", "keyup", 1}
}

const (
	driveArriveTime = 2 * time.Second
	driveLastTime   = 300 * time.Millisecond
)

var errNotArrived = errors.New("the input did not arrive in the page: macOS or WebKit dropped it, or a native menu took it")

// arrived says whether all of the input has been counted, over every document that could get it,
// and whether at least the first part has.
func (in driveInput) arrived(before, now []driveCounts) (all, first bool) {
	var a, b int
	for i := range before {
		if now[i] == nil {
			return true, true
		}
		a += now[i][in.first] - before[i][in.first]
		b += now[i][in.last] - before[i][in.last]
	}
	return a >= in.n && b >= in.n, a >= in.n
}

// await polls until the input has arrived. read gives the counts, nil for a document that is gone.
func (in driveInput) await(before []driveCounts, read func() []driveCounts, sleep func(time.Duration)) error {
	const step = 20 * time.Millisecond
	var spent, since time.Duration
	for {
		all, first := in.arrived(before, read())
		switch {
		case all:
			return nil
		case first:
			if since += step; since > driveLastTime {
				return nil
			}
		case spent > driveArriveTime:
			return errNotArrived
		}
		sleep(step)
		spent += step
	}
}
