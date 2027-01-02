package project

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// Change is what a rename or an edit changed of one project, as its undo records it
// (internal/store/undo): the field's value before the call, and the one it left. A name is one
// value, the include patterns a list.
type Change struct {
	Project string   `json:"project"`
	Field   string   `json:"field"`
	Before  []string `json:"before"`
	After   []string `json:"after"`
}

// The fields of a Change.
const (
	FieldName           = "name"
	FieldIncludeIgnored = "include-ignored"
)

// Part is c as its undo records it, named by the project's id.
func (c Change) Part() undo.Part {
	data, _ := json.Marshal(c) // strings alone: it cannot fail
	return undo.Part{ID: c.Project, Data: data}
}

// ParseChange is the Change that p records.
func ParseChange(p undo.Part) (Change, error) {
	var c Change
	if err := json.Unmarshal(p.Data, &c); err != nil || c.Project == "" || (c.Field != FieldName && c.Field != FieldIncludeIgnored) {
		return Change{}, fmt.Errorf("an undo part of a project that this version cannot read: %s", p.Data)
	}
	return c, nil
}

// Now is c's field as the project has it now: its name, or its include patterns.
func (c Change) Now(name string, includes []string) []string {
	if c.Field == FieldName {
		return []string{name}
	}
	return includes
}

// Stands is how the project stands beside c, with its field as now holds it (Now), or gone when
// it is not registered: its undo puts back only what is still as c left it.
func (c Change) Stands(now []string, registered bool) (undo.Where, string) {
	switch {
	case !registered:
		return undo.Gone, "the project was removed since"
	case slices.Equal(now, c.After):
		return undo.AsLeft, ""
	case slices.Equal(now, c.Before):
		return undo.AsBefore, ""
	case c.Field == FieldName:
		return undo.Moved, "renamed to “" + strings.Join(now, "") + "” since"
	}
	return undo.Moved, "its ignored files to search changed since"
}

type undoingKey struct{}

// Undoing is ctx for a call that puts c back (undo.run): Rename and SetIncludeIgnored do it only
// while the project still stands as c left it, under the lock that they write under, and refuse
// with undo.ErrMoved else.
func Undoing(ctx context.Context, c Change) context.Context {
	return context.WithValue(ctx, undoingKey{}, &c)
}

// undoingIn is the change that ctx's call puts back, nil for any other call.
func undoingIn(ctx context.Context) *Change {
	c, _ := ctx.Value(undoingKey{}).(*Change)
	return c
}

// stillAsLeft is nil when ctx's call puts back no change, or one of field that st still stands
// as it left; else why it does not. g.renameMu is held.
func stillAsLeft(ctx context.Context, st *projectState, field string) error {
	c := undoingIn(ctx)
	if c == nil {
		return nil
	}
	meta := st.meta.Load()
	if c.Field != field {
		return fmt.Errorf("%w: a way back of the %s puts back no %s", undo.ErrMoved, c.Field, field)
	}
	if w, why := c.Stands(c.Now(meta.Name, meta.IncludeIgnored), true); w != undo.AsLeft {
		return fmt.Errorf("%w: %s", undo.ErrMoved, why)
	}
	return nil
}

// write runs do in a transaction with the undo of ctx's call (undo.Record), which records c:
// both are written, or neither.
func (g *Git) write(ctx context.Context, c Change, do func(*sql.Tx) error) (err error) {
	tx, err := g.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("project: %s of %s: %w", c.Field, c.Project, err)
	}
	defer func() {
		if err != nil {
			_ = tx.Rollback()
		}
	}()
	if err = do(tx); err != nil {
		return err
	}
	if err = undo.Record(ctx, tx, c.Part()); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return fmt.Errorf("project: %s of %s: %w", c.Field, c.Project, err)
	}
	return nil
}
