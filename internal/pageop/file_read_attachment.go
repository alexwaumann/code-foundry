package pageop

import (
	"cmp"
	"context"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// attachmentPart is the most of an attachment, an image or a PDF that was sent to a thread,
// that file.read gives at once (fileRead.attachment).
const attachmentPart = 1 << 20

// attachmentEtag is the etag of an attachment, which never changes.
const attachmentEtag = "attachment"

// attachment is a part of the image or PDF at a.Path that was sent to a thread, which the
// thread store reads (it opens no other file); ok is false for a path that is none, whose read
// then says what file.read says of it.
func (p fileRead) attachment(ctx context.Context, a pageapi.FileReadArgs) (pageapi.FilePart, bool, error) {
	var out pageapi.FilePart
	if p.Thread == nil {
		return out, false, nil
	}
	res, err := answer(p.Thread.ReadAttachment(ctx, connect.NewRequest(&v1.ReadAttachmentRequest{Path: a.Path})))
	if pageapi.CodeOf(err) == pageapi.NotFound {
		return out, false, nil
	}
	if err != nil {
		return out, true, err
	}
	switch {
	case a.Etag != "" && a.Etag != attachmentEtag:
		return out, true, pageapi.Errorf(pageapi.Changed, "%s has changed", a.Path)
	case a.After != "" || a.Tail:
		return out, true, pageapi.Errorf(pageapi.Invalid, "%s was sent to a thread, and is read by offset", a.Path)
	}
	data := res.GetData()
	if a.Offset > len(data) {
		return out, true, pageapi.Errorf(pageapi.Invalid, "the attachment has only %d bytes", len(data))
	}
	end := min(a.Offset+cmp.Or(a.Length, attachmentPart), a.Offset+attachmentPart, len(data))
	part := data[a.Offset:end]
	out = pageapi.FilePart{Etag: attachmentEtag, Size: len(data), Offset: a.Offset, Binary: true,
		Mark: markOf(int64(a.Offset), nil, part).String()}
	if end < len(data) {
		out.Next = end
	}
	out.MIME, out.Contents = res.GetMimeType(), part
	return out, true, nil
}
