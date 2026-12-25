package fsx

import (
	"context"
	"io/fs"
	"syscall"
)

// A Grant lets the caller of a Reader read one file that the Reader refuses: one that the user
// showed to a plugin's view of one File tab (internal/store/filegrant). It is asked at every check,
// as Refused is, so once it has ended it lets nothing through.
type Grant interface {
	// Covers reports whether path (absolute, cleaned) leads to the granted file now.
	Covers(path string) bool
}

// Granting is r for a caller that holds g: what r refuses and g covers is read. With a nil g it
// is r.
func (r *Reader) Granting(g Grant) *Reader {
	if g == nil {
		return r
	}
	out := *r
	refused, sweep := r.Refused, r.Sweep
	out.Refused = func(p string) bool { return refused(p) && !g.Covers(p) }
	out.Sweep = func() func(string) bool {
		each := sweep()
		return func(p string) bool { return each(p) && !g.Covers(p) }
	}
	return &out
}

type grantKey struct{}

// granted is a context that carries a Grant, and what it was made from.
type granted struct {
	context.Context
	grant Grant
}

func (c granted) Value(key any) any {
	if key == (grantKey{}) {
		return c.grant
	}
	return c.Context.Value(key)
}

// WithGrant is ctx for a read made under g, which GrantOf gives back. With a nil g it is ctx.
func WithGrant(ctx context.Context, g Grant) context.Context {
	if g == nil {
		return ctx
	}
	return granted{Context: Ungranted(ctx), grant: g}
}

// GrantOf is the Grant that ctx was given (WithGrant), or nil.
func GrantOf(ctx context.Context) Grant {
	g, _ := ctx.Value(grantKey{}).(Grant)
	return g
}

// Ungranted is the context that WithGrant made ctx from, or ctx: the same for every grant, so
// that what is kept for a context is kept once.
func Ungranted(ctx context.Context) context.Context {
	if c, ok := ctx.(granted); ok {
		return c.Context
	}
	return ctx
}

// LinkCount is the number of names that the file of fi has (hard links); 1 when the system does
// not say.
func LinkCount(fi fs.FileInfo) uint64 {
	if st, ok := fi.Sys().(*syscall.Stat_t); ok {
		return uint64(st.Nlink)
	}
	return 1
}
